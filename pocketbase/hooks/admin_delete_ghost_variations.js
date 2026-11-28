// ONE-SHOT admin cleanup route — APAGAR ESTE ARQUIVO após a execução (v0.0.296).
// Remove 16 variações fantasma da importação Tecson em product_variations:
// quantity=0, sem codigo_barras, criadas em 2026-11-27 00:24:23, que bloqueiam
// o scanner na montagem da maleta (/revendedoras/entrega).
//
// Segurança:
//  - apenas superadmin/admin ($apis.requireAuth);
//  - recebe os ids no body e SÓ apaga ids que estejam EXATAMENTE na lista abaixo
//    (a própria rota valida a lista, ignorando ids extranhos);
//  - confere in-loco que cada registro é a variação fantasma (quantity=0,
//    codigo_barras vazio) antes de apagar — registro que não confere é
//    reportado como "skipped" e PRESERVADO;
//  - roda em transação única: ou apaga tudo que confere, ou nada.
//
// JSVM (Skip Cloud): handlers isolados — sem import/export, sem spread de
// objeto, declarações duplicadas inline dentro do callback.

routerAdd(
  'POST',
  '/backend/v1/admin/delete-ghost-variations',
  (e) => {
    const authUser = e.auth
    if (!authUser) return e.json(401, { error: 'Não autorizado.' })

    const role = authUser.getString('role')
    const isUsersAuth = authUser.collection().name === 'users'
    if (!isUsersAuth || (role !== 'superadmin' && role !== 'admin')) {
      return e.json(403, { error: 'Apenas superadmin/admin podem executar a limpeza.' })
    }

    // Lista fechada dos 16 ids fantasma (verificados por db_query antes: todos
    // com quantity=0, codigo_barras vazio, created 2026-11-27 00:24:23).
    const GHOST_IDS = [
      'tym5x6n4vgx5l00',
      'ikdgbjinow9bws2',
      '5ior86rzq244fhn',
      '7c4l0xe4gz7ptdw',
      'emyone1h2qrfwe5',
      'sh19c99gmtx9cyx',
      '7lzz6l5bdy6if4j',
      '5ap8w4sj44fzdyo',
      '59lzofiqk5guwwo',
      '69vxv4apsi40z36',
      'x334hunfi7acbf0',
      '6013ntrv36qypp7',
      'u1e4qwr1wefpe0t',
      'jnca26dik818jht',
      '1y2wpj5p2zmrz82',
      'a6uolu6m8n3y2vc',
    ]

    const body = e.requestInfo().body || {}
    const dryRun = !!body.dry_run

    // dry_run=true: apenas verifica existência e perfil de cada id — nada apagado.
    if (dryRun) {
      const found = []
      const missing = []
      const mismatched = []
      for (let i = 0; i < GHOST_IDS.length; i++) {
        const id = GHOST_IDS[i]
        try {
          const rec = $app.findRecordById('product_variations', id)
          const qty = rec.getInt('quantity') || 0
          const bc = String(rec.getString('codigo_barras') || '')
          if (qty !== 0 || bc !== '') {
            mismatched.push({ id: id, quantity: qty, codigo_barras: bc })
          } else {
            found.push(id)
          }
        } catch (_) {
          missing.push(id)
        }
      }
      return e.json(200, {
        success: true,
        dry_run: true,
        found: found,
        missing: missing,
        mismatched: mismatched,
        message: 'Prévia: nada foi apagado.',
      })
    }

    const response = {
      success: false,
      deleted: [],
      skipped: [],
      missing: [],
    }

    try {
      $app.runInTransaction((txApp) => {
        for (let i = 0; i < GHOST_IDS.length; i++) {
          const id = GHOST_IDS[i]
          let rec = null
          try {
            rec = txApp.findRecordById('product_variations', id)
          } catch (_) {
            response.missing.push(id)
            continue
          }
          // Só apaga se o registro ainda é a variação fantasma esperada.
          const qty = rec.getInt('quantity') || 0
          const bc = String(rec.getString('codigo_barras') || '')
          if (qty !== 0 || bc !== '') {
            response.skipped.push({
              id: id,
              reason:
                'registro não confere com o perfil fantasma (quantity/codigo_barras) — PRESERVADO',
            })
            continue
          }
          txApp.delete(rec)
          response.deleted.push(id)
        }
      })
      response.success = true
      console.log(
        'admin/delete-ghost-variations:',
        response.deleted.length,
        'apagadas,',
        response.skipped.length,
        'preservadas,',
        response.missing.length,
        'inexistentes',
      )
      return e.json(200, response)
    } catch (err) {
      console.log('admin/delete-ghost-variations erro:', err.message)
      return e.json(400, { error: err.message || 'Falha na limpeza.' })
    }
  },
  $apis.requireAuth(),
)
