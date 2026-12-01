/**
 * Campo blocks_snapshot (JSON) na coleção reseller_deliveries: retrato
 * imutável dos blocos da montagem ([{ seq, piece_ids: [productId, ...] }]),
 * gravado na confirmação da entrega e usado pelo Termo de Recebimento.
 * Sem editar coleção no app — só via migração (regra do projeto).
 */
migrate(
  (app) => {
    const collection = app.findCollectionByNameOrId('reseller_deliveries')
    if (collection.fields.getByName('blocks_snapshot')) return
    collection.fields.add(new JSONField({ name: 'blocks_snapshot', required: false }))
    app.save(collection)
  },
  (app) => {
    const collection = app.findCollectionByNameOrId('reseller_deliveries')
    const field = collection.fields.getByName('blocks_snapshot')
    if (field) {
      collection.fields.removeByName('blocks_snapshot')
      app.save(collection)
    }
  },
)
