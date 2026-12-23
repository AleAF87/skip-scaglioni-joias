// Hook da collection users — sincronismo de status com a collection resellers.
//
// onUpdate: quando um usuário com role = 'reseller' tem o status alterado,
// o registro correspondente em resellers muda junto (mesmo valor — os dois
// lados usam active/pending/rejected/disabled). Assim, desativar o usuário na
// tela de Usuários (ou em qualquer outro ponto: painel, API) remove a
// revendedora das listas que filtram status='active' (ex.: seletor da
// importação Tecson revendedora); reativar/aprovar restaura.
//
// onCreate: usuário reseller criado JÁ desativado (status != 'active') não
// deve nascer como revendedora ativa — o registro é criado com o status do
// usuário. (A criação em si continua no hook users_reseller_create.js; aqui só
// alinhamos o status quando o nascer já vem desativado.)
//
// NOTA: o JSVM executa callbacks em VM separada — nenhuma função/variável
// top-level é acessível dentro dos callbacks; tudo inline. Sem object spread;
// sem specifier Node (nem em comentários).

onRecordUpdate((e) => {
  const user = e.record
  const role = (user.getString('role') || '').trim()
  if (role !== 'reseller') {
    return e.next()
  }

  const newStatus = (user.getString('status') || '').trim()
  const orig = e.record.original()

  // Só age quando o status REALMENTE mudou (evita tocar em resellers em
  // qualquer edição de perfil do usuário).
  const oldStatus = (orig.getString('status') || '').trim()
  if (!newStatus || newStatus === oldStatus) {
    return e.next()
  }

  const userId = user.id

  const existing = $app.findRecordsByFilter('resellers', "user = '" + userId + "'", '', 1, 0)
  if (!existing || existing.length === 0) {
    // Sem registro em resellers: nada a sincronizar (criação é responsabilidade
    // do hook users_reseller_create.js).
    return e.next()
  }

  for (let i = 0; i < existing.length; i++) {
    const rec = existing[i]
    const current = (rec.getString('status') || '').trim()
    if (current === newStatus) {
      continue // idempotente: já está alinhado
    }
    rec.set('status', newStatus)
    $app.save(rec)
    console.log(
      '[users_reseller_status] resellers ' + rec.id + ' status ' + current + ' -> ' + newStatus,
    )
  }

  return e.next()
}, 'users')

onRecordCreate((e) => {
  const user = e.record
  const role = (user.getString('role') || '').trim()
  if (role !== 'reseller') {
    return e.next()
  }

  const newStatus = (user.getString('status') || '').trim()
  if (!newStatus || newStatus === 'active') {
    return e.next() // ativo: fluxo normal do users_reseller_create.js
  }

  // Usuário reseller criado JÁ desativado/reprovado: alinha o registro criado
  // pelo hook users_reseller_create.js (que nasce sempre 'active').
  const userId = user.id
  const existing = $app.findRecordsByFilter('resellers', "user = '" + userId + "'", '', 1, 0)
  if (!existing || existing.length === 0) {
    return e.next()
  }

  for (let i = 0; i < existing.length; i++) {
    const rec = existing[i]
    const current = (rec.getString('status') || '').trim()
    if (current === newStatus) {
      continue
    }
    rec.set('status', newStatus)
    $app.save(rec)
    console.log(
      '[users_reseller_status] onCreate: resellers ' +
        rec.id +
        ' status ' +
        current +
        ' -> ' +
        newStatus,
    )
  }

  return e.next()
}, 'users')
