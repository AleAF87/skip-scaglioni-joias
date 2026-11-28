migrate(
  (app) => {
    // Rascunho da geração de etiquetas + histórico de impressões.
    //
    // Mesmo modelo da maleta (reseller_delivery_drafts, migração 20261126130002):
    // um registro por item da fila, persistido automaticamente (sem botão salvar),
    // para continuar a lista em outro dispositivo. O tipo `draft` guarda a fila
    // atual; o tipo `history` guarda as últimas impressões (máx. 10, sem
    // duplicar listas idênticas consecutivas).
    //
    // Campos:
    //  - owner (relation users): quem criou; regras só permitem ver/editar o próprio.
    //  - kind: 'draft' | 'history'
    //  - product_id: id do produto (draft). Para history, vazio — os itens vão
    //    todos em items_json.
    //  - quantity, selling_price: qtde/impressões do item (draft) ou 0 (history).
    //  - payload_json:
    //      draft   → snapshot do produto na hora da inclusão (como product_json
    //                da maleta), para reconstruir a lista fielmente.
    //      history → { items: [...], contentOptions: {...}, templateId: 'A4349', printedAt }
    //  - added_seq: ordem de inclusão (draft) / timestamp da impressão (history).
    const users = app.findCollectionByNameOrId('users')
    const ownerOrAdmin =
      '@request.auth.id != "" && (owner = @request.auth.id || @request.auth.role = "admin" || @request.auth.role = "superadmin")'
    try {
      // Idempotente: se já existe, apenas garante as regras.
      const col = app.findCollectionByNameOrId('label_generation_records')
      col.listRule = ownerOrAdmin
      col.viewRule = ownerOrAdmin
      col.updateRule = ownerOrAdmin
      col.deleteRule = ownerOrAdmin
      app.save(col)
      return
    } catch (e) {
      // não existe ainda — cria abaixo
    }
    const col = new Collection({
      name: 'label_generation_records',
      type: 'base',
      listRule: ownerOrAdmin,
      viewRule: ownerOrAdmin,
      createRule: '@request.auth.id != "" && @request.body.owner = @request.auth.id',
      updateRule: ownerOrAdmin,
      deleteRule: ownerOrAdmin,
      fields: [
        {
          name: 'owner',
          type: 'relation',
          required: true,
          collectionId: users.id,
          maxSelect: 1,
          cascadeDelete: true,
        },
        {
          name: 'kind',
          type: 'select',
          required: true,
          maxSelect: 1,
          values: ['draft', 'history'],
        },
        { name: 'product_id', type: 'text', required: false },
        { name: 'quantity', type: 'number', required: false, onlyInt: true },
        { name: 'selling_price', type: 'number', required: false },
        { name: 'added_seq', type: 'number', required: false, onlyInt: true },
        { name: 'payload_json', type: 'json', required: true, maxSize: 2000000 },
        // Coleções criadas via JSVM (new Collection) NÃO ganham created/updated
        // autodate automaticamente — declarar explicitamente (lição da maleta).
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
        { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      ],
    })
    app.save(col)
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('label_generation_records')
      app.delete(col)
    } catch (e) {
      // coleção já inexistente
    }
  },
)
