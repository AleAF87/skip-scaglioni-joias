// Hook de reparo (superadmin/admin) — sincronismo de status entre users e
// resellers: alinha resellers.status ao status REAL do usuário role=reseller
// para TODOS os registros dessincronizados (ex.: usuário desativado na tela de
// Usuários mas registro em resellers ainda 'active', que por isso aparece no
// seletor da importação Tecson e em /revendedoras).
//
// Rota: POST /backend/v1/resellers/sync-status-repair
// Padrão das limpezas/reparos existentes: dry-run obrigatório (prévia antes de
// gravar), idempotente, não toca em posse/estoque/entregas/importadores.
// Sem object spread; sem specifier Node (nem em comentários).

routerAdd('POST', '/backend/v1/resellers/sync-status-repair', (e) => {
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

  let checked = 0
  let misaligned = 0
  let fixed = 0
  const details = []

  try {
    $app.runInTransaction((txApp) => {
      // Todos os usuários com papel de revendedora (qualquer status).
      const resellerUsers = txApp.findRecordsByFilter('users', "role = 'reseller'", 'created', 0, 0)

      for (let i = 0; i < resellerUsers.length; i++) {
        const u = resellerUsers[i]
        const uId = u.id
        const uStatus = (u.getString('status') || '').trim()
        checked++

        const linked = txApp.findRecordsByFilter('resellers', "user = '" + uId + "'", '', 0, 0)
        if (!linked || linked.length === 0) {
          continue // órfãs são caso do reparo backfill-orphans
        }

        for (let j = 0; j < linked.length; j++) {
          const rec = linked[j]
          const rStatus = (rec.getString('status') || '').trim()
          if (rStatus === uStatus) {
            continue // alinhado
          }

          misaligned++
          const detail = {
            reseller_id: rec.id,
            user_id: uId,
            name: (rec.getString('name') || '').trim() || (u.getString('name') || '').trim(),
            email: (rec.getString('email') || '').trim() || (u.email() || '').trim(),
            user_status: uStatus,
            current_reseller_status: rStatus,
            final_reseller_status: uStatus,
          }

          if (dryRun) {
            details.push(detail)
            continue
          }

          rec.set('status', uStatus)
          txApp.save(rec)
          fixed++
          detail.fixed = true
          details.push(detail)
        }
      }
    })

    return e.json(200, {
      success: true,
      dry_run: dryRun,
      users_checked: checked,
      misaligned: misaligned,
      fixed: fixed,
      details: details,
    })
  } catch (err) {
    const msg = err ? err.message || String(err) : 'Falha no reparo de sincronismo de status.'
    return e.json(400, { error: msg })
  }
})
