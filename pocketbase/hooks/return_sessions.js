// Hook de sessão de devolução de revendedora (v0.0.415)
// Segue o padrão INLINE do reseller_stock_operations.js — JSVM do Skip Cloud:
// NADA de declarações top-level (o erro de scoping v0.0.414 veio de 'rsJson');
// cada callback routerAdd carrega toda a sua lógica dentro do próprio corpo.
//
// Rotas (todas POST, autenticadas):
// 1. POST /backend/v1/return-session/load    -> sessão aberta da revendedora (ou null) + eventos recentes
// 2. POST /backend/v1/return-session/upsert  -> cria/atualiza a sessão em andamento (autosave agrupado)
// 3. POST /backend/v1/return-session/log     -> grava um evento de peça/ação (data/hora do servidor)
// 4. POST /backend/v1/return-session/finalize-> marca a sessão como finalized e vincula o acerto (return_ref)
// 5. POST /backend/v1/return-session/reopen  -> reabre a sessão (admin/superadmin) para corrigir posições
// 6. POST /backend/v1/return-session/import-local -> importa rascunho do localStorage p/ o banco
// 7. POST /backend/v1/return-session/by-reseller-list -> lista de acertos anteriores (inclui quitados)

// ---- 1. LOAD -------------------------------------------------------------
routerAdd(
  'POST',
  '/backend/v1/return-session/load',
  (e) => {
    const authUser = e.auth
    if (!authUser) return e.json(401, { error: 'Não autorizado.' })

    const body = e.requestInfo().body || {}
    const resellerId = body.reseller_id
    if (!resellerId) return e.json(400, { error: 'Revendedora não informada.' })

    try {
      const role = authUser.getString('role')
      const isTeam = role === 'superadmin' || role === 'admin' || role === 'operator'
      const reseller = $app.findRecordById('resellers', resellerId)
      const isOwner = reseller.getString('user') === authUser.id
      if (!isTeam && !isOwner) {
        return e.json(403, { error: 'Você não tem permissão nesta devolução.' })
      }

      // Sessão aberta mais recente da revendedora (uma por revendedora).
      let session = null
      try {
        const openList = $app.findRecordsByFilter(
          'return_sessions',
          "reseller = '" + resellerId + "' && status = 'open'",
          '-created',
          1,
          0,
        )
        if (openList.length > 0) session = openList[0]
      } catch (_) {}

      let events = []
      if (session) {
        try {
          const evList = $app.findRecordsByFilter(
            'return_event_log',
            "session = '" + session.id + "'",
            '-created',
            200,
            0,
          )
          for (let i = 0; i < evList.length; i++) {
            const ev = evList[i]
            events.push({
              id: ev.id,
              action: ev.getString('action'),
              product_id: ev.getString('product_id'),
              product_code: ev.getString('product_code'),
              product_name: ev.getString('product_name'),
              from_bucket: ev.getString('from_bucket'),
              to_bucket: ev.getString('to_bucket'),
              actor_name: ev.getString('actor_name'),
              detail: ev.getString('detail'),
              after_reopen: ev.getBool('after_reopen'),
              created: ev.getString('created'),
            })
          }
        } catch (evErr) {
          console.log('return-session/load: falha ao ler eventos: ' + evErr)
        }
      }

      // Acertos anteriores da revendedora (inclui quitados) p/ a lista da aba.
      let settlements = []
      try {
        const retList = $app.findRecordsByFilter(
          'reseller_returns',
          "reseller = '" + resellerId + "'",
          '-created',
          50,
          0,
        )
        for (let i = 0; i < retList.length; i++) {
          const r = retList[i]
          settlements.push({
            id: r.id,
            code: r.getString('code'),
            created: r.getString('created'),
            total_returned_qty: r.getInt('total_returned_qty'),
            total_pending_qty: r.getInt('total_pending_qty'),
            total_sold_qty: r.getInt('total_sold_qty'),
            total_financial_due: r.getFloat('total_financial_due'),
            total_paid: r.getFloat('total_paid'),
            balance_due: r.getFloat('balance_due'),
            financial_status: r.getString('financial_status'),
            delivery_code: r.getString('delivery_code'),
          })
        }
      } catch (retErr) {
        console.log('return-session/load: falha ao ler acertos: ' + retErr)
      }

      return e.json(200, {
        success: true,
        session: session
          ? {
              id: session.id,
              reseller: session.getString('reseller'),
              status: session.getString('status'),
              pieces: session.getString('pieces') || '[]',
              delivery_ref: session.getString('delivery_ref'),
              delivery_code: session.getString('delivery_code'),
              return_ref: session.getString('return_ref'),
              opened_by_name: session.getString('opened_by_name'),
              updated_by_name: session.getString('updated_by_name'),
              opened_by: session.getString('opened_by'),
              updated_by: session.getString('updated_by'),
              reopened: session.getBool('reopened'),
              created: session.getString('created'),
              updated: session.getString('updated'),
            }
          : null,
        events: events,
        settlements: settlements,
      })
    } catch (err) {
      console.log('Erro em return-session/load: ' + (err.message || err))
      return e.json(400, { error: err.message || 'Falha ao carregar sessão de devolução.' })
    }
  },
  $apis.requireAuth(),
)

// ---- 2. UPSERT (autosave) -------------------------------------------------
routerAdd(
  'POST',
  '/backend/v1/return-session/upsert',
  (e) => {
    const authUser = e.auth
    if (!authUser) return e.json(401, { error: 'Não autorizado.' })

    const role = authUser.getString('role')
    if (role !== 'superadmin' && role !== 'admin' && role !== 'operator') {
      return e.json(403, { error: 'Apenas a equipe pode iniciar/editar a devolução.' })
    }

    const body = e.requestInfo().body || {}
    const resellerId = body.reseller_id
    if (!resellerId) return e.json(400, { error: 'Revendedora não informada.' })
    const piecesJson =
      typeof body.pieces === 'string' ? body.pieces : JSON.stringify(body.pieces || [])
    if (piecesJson.length > 900000) {
      return e.json(400, { error: 'Sessão grande demais para salvar.' })
    }

    try {
      const actorName = authUser.getString('name') || 'Equipe'
      const reseller = $app.findRecordById('resellers', resellerId)
      let result = null
      $app.runInTransaction((txApp) => {
        let session = null
        const openList = txApp.findRecordsByFilter(
          'return_sessions',
          "reseller = '" + resellerId + "' && status = 'open'",
          '-created',
          1,
          0,
        )
        if (openList.length > 0) {
          session = openList[0]
        } else {
          const col = txApp.findCollectionByNameOrId('return_sessions')
          session = new Record(col)
          session.set('reseller', resellerId)
          session.set('status', 'open')
          session.set('opened_by', authUser.id)
          session.set('opened_by_name', actorName)
        }
        session.set('pieces', piecesJson)
        session.set('updated_by', authUser.id)
        session.set('updated_by_name', actorName)
        if (body.delivery_ref) session.set('delivery_ref', body.delivery_ref)
        if (body.delivery_code) session.set('delivery_code', body.delivery_code)
        txApp.save(session)
        result = {
          session_id: session.id,
          created: session.getString('created'),
          updated: session.getString('updated'),
          opened_by_name: session.getString('opened_by_name'),
          updated_by_name: session.getString('updated_by_name'),
          status: session.getString('status'),
        }
      })
      return e.json(200, { success: true, session: result })
    } catch (err) {
      console.log('Erro em return-session/upsert: ' + (err.message || err))
      return e.json(400, { error: err.message || 'Falha ao salvar sessão de devolução.' })
    }
  },
  $apis.requireAuth(),
)

// ---- 3. LOG de eventos ----------------------------------------------------
routerAdd(
  'POST',
  '/backend/v1/return-session/log',
  (e) => {
    const authUser = e.auth
    if (!authUser) return e.json(401, { error: 'Não autorizado.' })

    const role = authUser.getString('role')
    if (role !== 'superadmin' && role !== 'admin' && role !== 'operator') {
      return e.json(403, { error: 'Apenas a equipe pode registrar ações da devolução.' })
    }

    const body = e.requestInfo().body || {}
    const resellerId = body.reseller_id
    if (!resellerId) return e.json(400, { error: 'Revendedora não informada.' })

    try {
      const actorName = authUser.getString('name') || 'Equipe'
      const single = {
        action: body.action,
        product_id: body.product_id,
        product_code: body.product_code,
        product_name: body.product_name,
        from_bucket: body.from_bucket,
        to_bucket: body.to_bucket,
        detail: body.detail,
      }
      const batch = Array.isArray(body.events) ? body.events : [single]
      const savedIds = []
      $app.runInTransaction((txApp) => {
        // Garante sessão open (o autosave cria antes, mas log sozinho também deve funcionar)
        let session = null
        const openList = txApp.findRecordsByFilter(
          'return_sessions',
          "reseller = '" + resellerId + "' && status = 'open'",
          '-created',
          1,
          0,
        )
        if (openList.length > 0) {
          session = openList[0]
        } else {
          const col = txApp.findCollectionByNameOrId('return_sessions')
          session = new Record(col)
          session.set('reseller', resellerId)
          session.set('status', 'open')
          session.set('opened_by', authUser.id)
          session.set('opened_by_name', actorName)
          session.set('pieces', '[]')
          txApp.save(session)
        }

        const col = txApp.findCollectionByNameOrId('return_event_log')
        for (let i = 0; i < batch.length; i++) {
          const ev = batch[i] || {}
          if (!ev.action) continue
          const rec = new Record(col)
          rec.set('session', session.id)
          rec.set('reseller', resellerId)
          rec.set('action', String(ev.action))
          if (ev.product_id) rec.set('product_id', String(ev.product_id))
          if (ev.product_code) rec.set('product_code', String(ev.product_code))
          if (ev.product_name) rec.set('product_name', String(ev.product_name))
          if (ev.from_bucket) rec.set('from_bucket', String(ev.from_bucket))
          if (ev.to_bucket) rec.set('to_bucket', String(ev.to_bucket))
          if (ev.detail) rec.set('detail', String(ev.detail).slice(0, 500))
          rec.set('actor', authUser.id)
          rec.set('actor_name', actorName)
          rec.set('after_reopen', !!body.after_reopen)
          txApp.save(rec)
          savedIds.push(rec.id)
        }
      })
      return e.json(200, { success: true, saved: savedIds.length, ids: savedIds })
    } catch (err) {
      console.log('Erro em return-session/log: ' + (err.message || err))
      return e.json(400, { error: err.message || 'Falha ao registrar ação da devolução.' })
    }
  },
  $apis.requireAuth(),
)

// ---- 4. FINALIZE ----------------------------------------------------------
routerAdd(
  'POST',
  '/backend/v1/return-session/finalize',
  (e) => {
    const authUser = e.auth
    if (!authUser) return e.json(401, { error: 'Não autorizado.' })

    const role = authUser.getString('role')
    if (role !== 'superadmin' && role !== 'admin' && role !== 'operator') {
      return e.json(403, { error: 'Apenas a equipe pode finalizar a devolução.' })
    }

    const body = e.requestInfo().body || {}
    const resellerId = body.reseller_id
    if (!resellerId) return e.json(400, { error: 'Revendedora não informada.' })

    try {
      const actorName = authUser.getString('name') || 'Equipe'
      const returnRef = body.return_ref || ''
      $app.runInTransaction((txApp) => {
        const openList = txApp.findRecordsByFilter(
          'return_sessions',
          "reseller = '" + resellerId + "' && status = 'open'",
          '-created',
          1,
          0,
        )
        if (openList.length === 0) {
          throw new Error('Nenhuma sessão de devolução aberta para esta revendedora.')
        }
        const session = openList[0]
        session.set('status', 'finalized')
        if (returnRef) session.set('return_ref', returnRef)
        session.set('updated_by', authUser.id)
        session.set('updated_by_name', actorName)
        txApp.save(session)

        // Evento de finalização (data/hora do servidor, autor)
        const col = txApp.findCollectionByNameOrId('return_event_log')
        const rec = new Record(col)
        rec.set('session', session.id)
        rec.set('reseller', resellerId)
        rec.set('action', 'finalize')
        rec.set('actor', authUser.id)
        rec.set('actor_name', actorName)
        rec.set('detail', 'Acerto finalizado' + (body.summary ? ' — ' + String(body.summary) : ''))
        rec.set('after_reopen', session.getBool('reopened'))
        txApp.save(rec)
      })
      return e.json(200, { success: true })
    } catch (err) {
      console.log('Erro em return-session/finalize: ' + (err.message || err))
      return e.json(400, { error: err.message || 'Falha ao finalizar sessão de devolução.' })
    }
  },
  $apis.requireAuth(),
)

// ---- 5. REOPEN (admin/superadmin) ------------------------------------------
routerAdd(
  'POST',
  '/backend/v1/return-session/reopen',
  (e) => {
    const authUser = e.auth
    if (!authUser) return e.json(401, { error: 'Não autorizado.' })

    const role = authUser.getString('role')
    if (role !== 'superadmin' && role !== 'admin') {
      return e.json(403, { error: 'Apenas administradores podem reabrir um acerto.' })
    }

    const body = e.requestInfo().body || {}
    const returnId = body.return_id
    if (!returnId) return e.json(400, { error: 'Acerto não informado.' })

    try {
      const actorName = authUser.getString('name') || 'Equipe'
      let sessionPayload = null
      $app.runInTransaction((txApp) => {
        const returnRec = txApp.findRecordById('reseller_returns', returnId)
        const resellerId = returnRec.getString('reseller')

        // Fecha qualquer sessão aberta anterior da revendedora (não deve haver)
        const openList = txApp.findRecordsByFilter(
          'return_sessions',
          "reseller = '" + resellerId + "' && status = 'open'",
          '-created',
          1,
          0,
        )
        if (openList.length > 0) {
          throw new Error('Esta revendedora já tem uma devolução em andamento.')
        }

        // Nova sessão a partir das posições SALVAS do PRÓPRIO acerto
        // (reseller_returns.items) — nunca do array do front, que incluiria a
        // posse ATUAL (a maleta nova em aberto) na sessão reaberta.
        // Mesma normalização de key do fechamento (reseller_stock_operations.js):
        // pieces = [{ key: 'productId::variationId', qty, ... }] com key
        // 'productId::' quando a peça não tem variação.
        const itemsJson = returnRec.getString('items') || '[]'
        let savedItems = []
        try {
          savedItems = JSON.parse(itemsJson)
          if (!Array.isArray(savedItems)) savedItems = []
        } catch (parseErr) {
          console.log('return-session/reopen: items JSON inválido no acerto ' + returnId)
          savedItems = []
        }
        const piecesSeeded = []
        for (let sIdx = 0; sIdx < savedItems.length; sIdx++) {
          const it = savedItems[sIdx] || {}
          if (!it.product_id) continue
          const returnedQty = parseInt(it.returned_qty, 10) || 0
          const pendingQty = parseInt(it.pending_qty, 10) || 0
          const pieceQty = returnedQty + pendingQty
          if (pieceQty <= 0) continue
          const variationId = it.variation_id || ''
          piecesSeeded.push({
            key: String(it.product_id) + '::' + String(variationId),
            product_id: String(it.product_id),
            variation_id: String(variationId),
            qty: pieceQty,
          })
        }

        const col = txApp.findCollectionByNameOrId('return_sessions')
        const session = new Record(col)
        session.set('reseller', resellerId)
        session.set('status', 'open')
        session.set('pieces', JSON.stringify(piecesSeeded))
        session.set('return_ref', returnRec.id)
        session.set('delivery_ref', returnRec.getString('delivery_ref'))
        session.set('delivery_code', returnRec.getString('delivery_code'))
        session.set('opened_by', authUser.id)
        session.set('opened_by_name', actorName)
        session.set('updated_by', authUser.id)
        session.set('updated_by_name', actorName)
        session.set('reopened', true)
        txApp.save(session)

        // Log da reabertura
        const logCol = txApp.findCollectionByNameOrId('return_event_log')
        const rec = new Record(logCol)
        rec.set('session', session.id)
        rec.set('reseller', resellerId)
        rec.set('action', 'reopen')
        rec.set('actor', authUser.id)
        rec.set('actor_name', actorName)
        rec.set(
          'detail',
          'Acerto #' + returnRec.getString('code') + ' reaberto para correção de posições',
        )
        rec.set('after_reopen', true)
        txApp.save(rec)

        sessionPayload = { session_id: session.id, reseller: resellerId }
      })
      return e.json(200, { success: true, session: sessionPayload })
    } catch (err) {
      console.log('Erro em return-session/reopen: ' + (err.message || err))
      return e.json(400, { error: err.message || 'Falha ao reabrir acerto.' })
    }
  },
  $apis.requireAuth(),
)

// ---- 6. IMPORT-LOCAL (rascunho localStorage -> banco) ----------------------
routerAdd(
  'POST',
  '/backend/v1/return-session/import-local',
  (e) => {
    const authUser = e.auth
    if (!authUser) return e.json(401, { error: 'Não autorizado.' })

    const role = authUser.getString('role')
    if (role !== 'superadmin' && role !== 'admin' && role !== 'operator') {
      return e.json(403, { error: 'Apenas a equipe pode importar o rascunho local.' })
    }

    const body = e.requestInfo().body || {}
    const resellerId = body.reseller_id
    const piecesJson =
      typeof body.pieces === 'string' ? body.pieces : JSON.stringify(body.pieces || [])
    if (!resellerId) return e.json(400, { error: 'Revendedora não informada.' })

    try {
      const actorName = authUser.getString('name') || 'Equipe'
      let result = null
      $app.runInTransaction((txApp) => {
        // Só importa se NÃO houver sessão open no banco (preserva a do banco)
        const openList = txApp.findRecordsByFilter(
          'return_sessions',
          "reseller = '" + resellerId + "' && status = 'open'",
          '-created',
          1,
          0,
        )
        if (openList.length > 0) {
          const s = openList[0]
          result = { session_id: s.id, imported: false, pieces: s.getString('pieces') }
          return
        }

        const col = txApp.findCollectionByNameOrId('return_sessions')
        const session = new Record(col)
        session.set('reseller', resellerId)
        session.set('status', 'open')
        session.set('pieces', piecesJson)
        session.set('opened_by', authUser.id)
        session.set('opened_by_name', actorName)
        session.set('updated_by', authUser.id)
        session.set('updated_by_name', actorName)
        txApp.save(session)

        // Evento de início da sessão (importada)
        const logCol = txApp.findCollectionByNameOrId('return_event_log')
        const rec = new Record(logCol)
        rec.set('session', session.id)
        rec.set('reseller', resellerId)
        rec.set('action', 'start')
        rec.set('actor', authUser.id)
        rec.set('actor_name', actorName)
        rec.set('detail', 'Sessão iniciada a partir de rascunho local deste dispositivo')
        txApp.save(rec)

        result = { session_id: session.id, imported: true, pieces: piecesJson }
      })
      return e.json(200, { success: true, session: result })
    } catch (err) {
      console.log('Erro em return-session/import-local: ' + (err.message || err))
      return e.json(400, { error: err.message || 'Falha ao importar rascunho local.' })
    }
  },
  $apis.requireAuth(),
)

// ---- 7. ACERTOS ANTERIORES por revendedora ---------------------------------
routerAdd(
  'POST',
  '/backend/v1/return-session/by-reseller-list',
  (e) => {
    const authUser = e.auth
    if (!authUser) return e.json(401, { error: 'Não autorizado.' })

    const body = e.requestInfo().body || {}
    const resellerId = body.reseller_id
    if (!resellerId) return e.json(400, { error: 'Revendedora não informada.' })

    try {
      const role = authUser.getString('role')
      const isTeam = role === 'superadmin' || role === 'admin' || role === 'operator'
      const reseller = $app.findRecordById('resellers', resellerId)
      const isOwner = reseller.getString('user') === authUser.id
      if (!isTeam && !isOwner) {
        return e.json(403, { error: 'Você não tem permissão nesta lista.' })
      }

      const retList = $app.findRecordsByFilter(
        'reseller_returns',
        "reseller = '" + resellerId + "'",
        '-created',
        100,
        0,
      )
      const settlements = []
      for (let i = 0; i < retList.length; i++) {
        const r = retList[i]
        settlements.push({
          id: r.id,
          code: r.getString('code'),
          created: r.getString('created'),
          total_returned_qty: r.getInt('total_returned_qty'),
          total_pending_qty: r.getInt('total_pending_qty'),
          total_sold_qty: r.getInt('total_sold_qty'),
          total_financial_due: r.getFloat('total_financial_due'),
          total_paid: r.getFloat('total_paid'),
          balance_due: r.getFloat('balance_due'),
          financial_status: r.getString('financial_status'),
          delivery_code: r.getString('delivery_code'),
        })
      }
      return e.json(200, { success: true, settlements: settlements })
    } catch (err) {
      console.log('Erro em return-session/by-reseller-list: ' + (err.message || err))
      return e.json(400, { error: err.message || 'Falha ao listar acertos.' })
    }
  },
  $apis.requireAuth(),
)
