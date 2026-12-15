/**
 * Lote 1 (v0.0.385) — Blocos da maleta como lista-rascunho com posição:
 * - reseller_delivery_drafts: `block_seq` (bloco do item, 1-based; vazio = fora
 *   de bloco) e `list_order` (posição explícita na lista — nenhum recálculo ao
 *   recarregar; a lista aparece exatamente como salva);
 * - reseller_deliveries: `return_deadline` (data) — prazo de devolução da
 *   maleta, sugerido 30 dias na montagem e editável depois.
 *
 * Backfill: itens gravados no modelo anterior recebem posição explícita —
 * block_seq = 1 (um bloco só) e list_order crescente pela antiga ordem
 * (mais-recente-primeiro invertida), preservando a lista como está salva.
 */
migrate(
  (app) => {
    const drafts = app.findCollectionByNameOrId('reseller_delivery_drafts')
    if (!drafts.fields.getByName('block_seq')) {
      drafts.fields.add(new NumberField({ name: 'block_seq', onlyInt: true, required: false }))
    }
    if (!drafts.fields.getByName('list_order')) {
      drafts.fields.add(new NumberField({ name: 'list_order', onlyInt: false, required: false }))
    }
    app.save(drafts)

    const deliveries = app.findCollectionByNameOrId('reseller_deliveries')
    if (!deliveries.fields.getByName('return_deadline')) {
      deliveries.fields.add(new DateField({ name: 'return_deadline' }))
    }
    app.save(deliveries)

    // Backfill de posição: rascunhos antigos (sem block_seq) viram bloco 1,
    // list_order decrescente pela data de criação (a lista era mais-recente-
    // primeiro; list_order maior = mais antigo = embaixo).
    const records = app.findRecordsByFilter(
      'reseller_delivery_drafts',
      "block_seq = '' || block_seq = 0",
      '-created',
      0,
      0,
    )
    let order = 0
    for (const rec of records) {
      order += 1
      rec.set('block_seq', 1)
      rec.set('list_order', order)
      app.save(rec)
    }
  },
  (app) => {
    const drafts = app.findCollectionByNameOrId('reseller_delivery_drafts')
    for (const name of ['block_seq', 'list_order']) {
      const f = drafts.fields.getByName(name)
      if (f) drafts.fields.removeByName(name)
    }
    app.save(drafts)
    const deliveries = app.findCollectionByNameOrId('reseller_deliveries')
    const f = deliveries.fields.getByName('return_deadline')
    if (f) deliveries.fields.removeByName('return_deadline')
    app.save(deliveries)
  },
)
