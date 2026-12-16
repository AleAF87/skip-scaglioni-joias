/**
 * Lote 2 (v0.0.392) — PDV: múltiplos pagamentos + fiado.
 * `payments` (json): lista de pagamentos lançados na tela de pagamento
 *   [{ method, amount, ... }] — cada pagamento com sua forma e valor.
 * `paid_amount` (number): soma dos pagamentos efetuados; total - paid_amount
 *   = saldo devedor (fiado) da venda concluída.
 * `sales` e `reseller_sales` recebem os mesmos campos.
 */
migrate(
  (app) => {
    const names = ['sales', 'reseller_sales']
    for (const n of names) {
      const col = app.findCollectionByNameOrId(n)
      if (!col.fields.getByName('payments')) {
        col.fields.add(new JSONField({ name: 'payments' }))
      }
      if (!col.fields.getByName('paid_amount')) {
        col.fields.add(new NumberField({ name: 'paid_amount', onlyInt: false, required: false }))
      }
      app.save(col)
    }
  },
  (app) => {
    for (const n of ['sales', 'reseller_sales']) {
      const col = app.findCollectionByNameOrId(n)
      for (const name of ['payments', 'paid_amount']) {
        const f = col.fields.getByName(name)
        if (f) col.fields.removeByName(name)
      }
      app.save(col)
    }
  },
)
