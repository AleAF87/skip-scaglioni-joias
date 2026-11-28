/**
 * Coleção delivery_blocks — blocos visuais da montagem da maleta.
 *
 * Cada clique em "Separar Bloco" fecha um bloco com a quantidade de peças
 * lançadas desde o último corte. Um registro por revendedora (o seq guarda
 * a ordem de criação: 1, 2, 3...). Visual apenas — não altera rascunho,
 * posse nem a entrega oficial.
 */
migrate(
  (app) => {
    const collection = new Collection({
      name: 'delivery_blocks',
      type: 'base',
      listRule:
        "@request.auth.id != '' && (owner = @request.auth.id || @request.auth.role = 'admin' || @request.auth.role = 'superadmin')",
      viewRule:
        "@request.auth.id != '' && (owner = @request.auth.id || @request.auth.role = 'admin' || @request.auth.role = 'superadmin')",
      createRule: "@request.auth.id != '' && @request.body.owner = @request.auth.id",
      updateRule:
        "@request.auth.id != '' && (owner = @request.auth.id || @request.auth.role = 'admin' || @request.auth.role = 'superadmin')",
      deleteRule:
        "@request.auth.id != '' && (owner = @request.auth.id || @request.auth.role = 'admin' || @request.auth.role = 'superadmin')",
      fields: [
        {
          name: 'reseller',
          type: 'relation',
          required: true,
          collectionId: app.findCollectionByNameOrId('resellers').id,
          cascadeDelete: true,
          maxSelect: 1,
        },
        {
          name: 'owner',
          type: 'relation',
          required: true,
          collectionId: '_pb_users_auth_',
          cascadeDelete: true,
          maxSelect: 1,
        },
        { name: 'seq', type: 'number', required: true, onlyInt: true },
        { name: 'pieces', type: 'number', required: true, onlyInt: true },
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
        { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      ],
    })
    app.save(collection)
  },
  (app) => {
    const collection = app.findCollectionByNameOrId('delivery_blocks')
    app.delete(collection)
  },
)
