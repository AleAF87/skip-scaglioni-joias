// Hook de reparo (superadmin/admin) — revendedoras órfãs: usuários com
// role = 'reseller' sem registro correspondente na collection resellers
// (bug do modal Novo Usuário antes do hook users_reseller_create.js).
//
// Rota: POST /backend/v1/resellers/backfill-orphans
// Padrão das limpezas/reparos existentes: dry-run obrigatório (prévia antes de
// gravar), idempotente (reexecutar não duplica), não toca em mais nada.
// Sem object spread; sem specifier Node (nem em comentários).

routerAdd('POST', '/backend/v1/resellers/backfill-orphans', (e) => {
  const authUser = e.auth
  if (!authUser) {
    return e.json(401, { error: 'Não autorizado. Faça login para continuar.' })
  }
  const actorRole = (authUser.getString('role') || '').trim()
  if (actorRole !== 'superadmin' && actorRole !== 'admin') {
    return e.json(403, { error: 'Apenas Administradores ou Superadmin podem executar o reparo.' })
  }

  const body = e.requestInfo().body || {}
  const dryRun = body.dry_run !== false

  let usersFound = 0
  let resellersCreated = 0
  const details = []

  try {
    $app.runInTransaction((txApp) => {
      // 1. Somente usuários role=reseller ATIVOS — desativado/reprovado/pendente
      // não ganha registro em resellers via backfill.
      const resellerUsers = txApp.findRecordsByFilter(
        'users',
        "role = 'reseller' && status = 'active'",
        'created',
        0,
        0,
      )

      for (let i = 0; i < resellerUsers.length; i++) {
        const u = resellerUsers[i]
        const uId = u.id

        // 2. Já tem registro em resellers? (idempotente)
        const existing = txApp.findRecordsByFilter('resellers', "user = '" + uId + "'", '', 1, 0)
        if (existing && existing.length > 0) {
          continue
        }

        usersFound++
        const email = (u.email() || '').trim()
        const name = (u.getString('name') || '').trim() || email || 'Revendedora (sem nome)'

        const detail = {
          user_id: uId,
          email: email,
          name: name,
          created: false,
          reason: '',
        }

        if (dryRun) {
          detail.reason = 'seria criada com os dados do usuário'
          details.push(detail)
          continue
        }

        const resellersCol = txApp.findCollectionByNameOrId('resellers')
        const reseller = new Record(resellersCol)
        reseller.set('user', uId)
        reseller.set('name', name)
        reseller.set('email', email)
        reseller.set('status', 'active')
        reseller.set('commission_rate', 30)

        const phone = (u.getString('phone') || '').trim()
        const document = (u.getString('document') || '').trim()
        const birthDate = (u.getString('birth_date') || '').trim()
        const city = (u.getString('city') || '').trim()
        const state = (u.getString('state') || '').trim()
        const street = (u.getString('address_street') || '').trim()
        const number = (u.getString('address_number') || '').trim()
        const complement = (u.getString('address_complement') || '').trim()
        const neighborhood = (u.getString('address_neighborhood') || '').trim()
        const zip = (u.getString('address_zip') || '').trim()

        if (phone) reseller.set('phone', phone)
        if (document) reseller.set('document', document)
        if (birthDate) reseller.set('birth_date', birthDate)
        if (city) reseller.set('city', city)
        if (state) reseller.set('state', state)
        if (street) reseller.set('address_street', street)
        if (number) reseller.set('address_number', number)
        if (complement) reseller.set('address_complement', complement)
        if (neighborhood) reseller.set('address_neighborhood', neighborhood)
        if (zip) reseller.set('address_zip', zip)

        txApp.save(reseller)
        resellersCreated++
        detail.created = true
        detail.reason = 'revendedora criada (id ' + reseller.id + ')'
        details.push(detail)
      }
    })

    return e.json(200, {
      success: true,
      dry_run: dryRun,
      users_found: usersFound,
      resellers_created: resellersCreated,
      details: details,
    })
  } catch (err) {
    const msg = err ? err.message || String(err) : 'Falha no reparo de revendedoras órfãs.'
    return e.json(400, { error: msg })
  }
})
