migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('label_generation_records')

    // Novos kinds para o modelo de salvamento em listas (retratos da fila).
    const kind = col.fields.getByName('kind')
    if (kind && kind.values) {
      const values = kind.values
      const wanted = ['draft', 'history', 'draft_list', 'auto_list']
      const missing = wanted.filter((v) => values.indexOf(v) === -1)
      if (missing.length > 0) {
        const next = values.concat(missing)
        // selectValues: maxSelect tem de continuar <= values.length
        kind.values = next
        if (kind.maxSelect && kind.maxSelect > next.length) kind.maxSelect = next.length
      }
    }

    // Título do salvamento nomeado (obrigatório na UI; opcional no banco para
    // tolerar os registros antigos que já existem).
    if (!col.fields.getByName('title')) {
      col.fields.add(new TextField({ name: 'title', max: 120 }))
    }

    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('label_generation_records')
    const kind = col.fields.getByName('kind')
    if (kind && kind.values) {
      kind.values = ['draft', 'history']
      if (kind.maxSelect && kind.maxSelect > 2) kind.maxSelect = 2
    }
    const title = col.fields.getByName('title')
    if (title) col.fields.removeByName('title')
    app.save(col)
  },
)
