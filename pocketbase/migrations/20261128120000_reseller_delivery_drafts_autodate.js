migrate(
  (app) => {
    // Correção: a coleção reseller_delivery_drafts foi criada sem os campos
    // autodate "created"/"updated" (a criação via JSVM não os adiciona sozinha),
    // e o serviço do rascunho usa sort=-created, o que dava HTTP 400 na listagem.
    const col = app.findCollectionByNameOrId('reseller_delivery_drafts')
    let changed = false
    if (!col.fields.getByName('created')) {
      col.fields.add(
        new Field({
          name: 'created',
          type: 'autodate',
          onCreate: true,
          onUpdate: false,
        }),
      )
      changed = true
    }
    if (!col.fields.getByName('updated')) {
      col.fields.add(
        new Field({
          name: 'updated',
          type: 'autodate',
          onCreate: true,
          onUpdate: true,
        }),
      )
      changed = true
    }
    if (changed) app.save(col)
  },
  (app) => {
    // Down: apenas remove os campos se existirem (mantém a coleção).
    try {
      const col = app.findCollectionByNameOrId('reseller_delivery_drafts')
      let removed = false
      for (const name of ['created', 'updated']) {
        try {
          col.fields.removeByName(name)
          removed = true
        } catch (e) {
          // campo já inexistente
        }
      }
      if (removed) app.save(col)
    } catch (e) {
      // coleção já inexistente
    }
  },
)
