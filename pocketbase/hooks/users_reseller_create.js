// Hook da collection users — criação de revendedora a partir de usuário.
//
// onCreate: quando o usuário criado tem role = 'reseller', cria também o
// registro correspondente na collection resellers (mesmo payload da rota
// resellers/direct-create), copiando os dados do próprio usuário. Isso vale
// para QUALQUER ponto de criação (modal Novo Usuário, painel, API) — corrige o
// bug em que a página /revendedoras não listava a pessoa por falta do registro.
// Comissão inicial padrão: 30%.
// NOTA: o JSVM executa callbacks em VM separada — nenhuma função/variável
// top-level é acessível dentro dos callbacks; tudo inline abaixo.
// Sem object spread; sem specifier Node (nem em comentários).

onRecordCreate((e) => {
  const user = e.record
  const role = (user.getString('role') || '').trim()
  if (role !== 'reseller') {
    return e.next()
  }

  const userId = user.id
  const name = (user.getString('name') || '').trim() || (user.email() || '').trim()
  const email = (user.email() || '').trim()

  // Idempotente: se já existe revendedora para este usuário, não cria outra.
  const existing = $app.findRecordsByFilter('resellers', "user = '" + userId + "'", '', 1, 0)
  if (existing && existing.length > 0) {
    return e.next()
  }

  const resellersCol = $app.findCollectionByNameOrId('resellers')
  const reseller = new Record(resellersCol)
  reseller.set('user', userId)
  reseller.set('name', name)
  reseller.set('email', email)
  reseller.set('status', 'active')
  reseller.set('commission_rate', 30)

  const phone = (user.getString('phone') || '').trim()
  const document = (user.getString('document') || '').trim()
  const birthDate = (user.getString('birth_date') || '').trim()
  const city = (user.getString('city') || '').trim()
  const state = (user.getString('state') || '').trim()
  const street = (user.getString('address_street') || '').trim()
  const number = (user.getString('address_number') || '').trim()
  const complement = (user.getString('address_complement') || '').trim()
  const neighborhood = (user.getString('address_neighborhood') || '').trim()
  const zip = (user.getString('address_zip') || '').trim()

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

  $app.save(reseller)
  console.log(
    '[users_reseller_create] resellers criado para usuario ' + userId + ' -> ' + reseller.id,
  )

  return e.next()
}, 'users')
