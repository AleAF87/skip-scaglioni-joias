migrate(
  (app) => {
    // Coleção de rascunho da maleta (montagem de entrega): um registro por item.
    // Persistência em tempo real — cada item adicionado é salvo automaticamente,
    // permitindo reabrir a lista em outro dispositivo (mesma revendedora/usuário).
    // Idempotente: se a coleção já existe, apenas garante as regras de acesso.
    const resellers = app.findCollectionByNameOrId('resellers')
    const users = app.findCollectionByNameOrId('users')
    const ownerOrAdmin =
      '@request.auth.id != "" && (owner = @request.auth.id || @request.auth.role = "admin" || @request.auth.role = "superadmin")'
    let col
    try {
      col = app.findCollectionByNameOrId('reseller_delivery_drafts')
      col.listRule = ownerOrAdmin
      col.viewRule = ownerOrAdmin
      col.updateRule = ownerOrAdmin
      col.deleteRule = ownerOrAdmin
      app.save(col)
      return
    } catch (e) {
      // não existe ainda — cria abaixo
    }
    col = new Collection({
      name: 'reseller_delivery_drafts',
      type: 'base',
      // Revendedora/usuário vê só o próprio rascunho; admin/superadmin veem de todos.
      listRule: ownerOrAdmin,
      viewRule: ownerOrAdmin,
      createRule: '@request.auth.id != "" && @request.body.owner = @request.auth.id',
      updateRule: ownerOrAdmin,
      deleteRule: ownerOrAdmin,
      fields: [
        {
          name: 'reseller',
          type: 'relation',
          required: true,
          collectionId: resellers.id,
          maxSelect: 1,
          cascadeDelete: true,
        },
        {
          name: 'owner',
          type: 'relation',
          required: true,
          collectionId: users.id,
          maxSelect: 1,
          cascadeDelete: true,
        },
        { name: 'product_id', type: 'text', required: true },
        { name: 'variation_id', type: 'text', required: false },
        { name: 'added_seq', type: 'number', required: false, onlyInt: true },
        { name: 'quantity', type: 'number', required: true, onlyInt: true },
        { name: 'selling_price', type: 'number', required: false },
        { name: 'product_json', type: 'json', required: true, maxSize: 2000000 },
      ],
    })
    app.save(col)
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('reseller_delivery_drafts')
      app.delete(col)
    } catch (e) {
      // coleção já inexistente
    }
  },
)
