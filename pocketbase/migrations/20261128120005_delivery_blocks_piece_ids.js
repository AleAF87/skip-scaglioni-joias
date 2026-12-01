/**
 * Bloco com LISTA de IDs de peças: campo piece_ids (JSON, array de IDs de
 * produtos) na coleção delivery_blocks. A quantidade de peças do bloco passa a
 * ser DERIVADA da lista; o antigo `pieces` (number required) deixa de ser
 * exigido (legado — blocos antigos são migrados: piece_ids herda `pieces`
 * posições vazias "" para não perder contagem, e o termo/folha as ignoram).
 */
migrate(
  (app) => {
    const collection = app.findCollectionByNameOrId('delivery_blocks')
    if (!collection.fields.getByName('piece_ids')) {
      collection.fields.add(new JSONField({ name: 'piece_ids', required: false, maxSize: 2000000 }))
    }
    const pieces = collection.fields.getByName('pieces')
    if (pieces) {
      pieces.required = false
    }
    // Migração de dados: bloco legado com `pieces` e sem `piece_ids` recebe
    // lista com o mesmo comprimento (entradas vazias — sem ID conhecido).
    const records = app.findRecordsByFilter('delivery_blocks', 'pieces > 0', '', 0, 0)
    for (const rec of records) {
      const hasIds = Array.isArray(rec.get('piece_ids')) && rec.get('piece_ids').length > 0
      if (hasIds) continue
      const legacyQty = Math.min(Math.max(Math.floor(rec.getInt('pieces') || 0), 0), 500)
      const legacyIds = []
      for (let i = 0; i < legacyQty; i++) legacyIds.push('')
      rec.set('piece_ids', legacyIds)
      app.save(rec)
    }
    app.save(collection)
  },
  (app) => {
    const collection = app.findCollectionByNameOrId('delivery_blocks')
    const field = collection.fields.getByName('piece_ids')
    if (field) {
      collection.fields.removeByName('piece_ids')
      app.save(collection)
    }
  },
)
