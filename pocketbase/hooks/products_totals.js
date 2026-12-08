// Hook to compute aggregated totals for products with optional filter query
// POST /backend/v1/products/totals
// Body: { filter?: string }
// Returns:
// {
//   total_invested_unit: number, // sum(invested_value)
//   total_selling_unit: number,  // sum(selling_price)
//   total_invested_stock: number, // sum(invested_value * quantity)
//   total_selling_stock: number,  // sum(selling_price * quantity)
//   total_quantity: number,       // sum(quantity)
//   total_items: number           // count of items
// }

routerAdd(
  'POST',
  '/backend/v1/products/totals',
  (e) => {
    try {
      const data = e.requestInfo().body || {}
      const filter = (data.filter || '').trim()

      let totalInvestedUnit = 0
      let totalSellingUnit = 0
      let totalInvestedStock = 0
      let totalSellingStock = 0
      let totalQuantity = 0
      let totalItems = 0

      // Os registros são lidos em páginas de 1000 (só uma página em memória por vez),
      // na mesma ordem padrão (sem sort) da consulta original, para manter os mesmos totais.
      const PAGE_SIZE = 1000

      // Mapa de quantidades em poder das revendedoras (reseller_stock_items)
      const resellerMap = {}
      try {
        let rOffset = 0
        while (true) {
          const resellerPage = $app.findRecordsByFilter(
            'reseller_stock_items',
            'quantity > 0',
            'id',
            PAGE_SIZE,
            rOffset,
          )
          for (let r = 0; r < resellerPage.length; r++) {
            const rRec = resellerPage[r]
            const pId = rRec.getString('product')
            const rQty = rRec.getInt('quantity') || 0
            if (pId) {
              resellerMap[pId] = (resellerMap[pId] || 0) + rQty
            }
          }
          if (resellerPage.length < PAGE_SIZE) {
            break
          }
          rOffset += PAGE_SIZE
        }
      } catch (eReseller) {
        console.log('Erro ao ler reseller_stock_items para totais:', eReseller.message)
      }

      let offset = 0
      while (true) {
        const records = $app.findRecordsByFilter('products', filter, '', PAGE_SIZE, offset)
        for (let i = 0; i < records.length; i++) {
          const rec = records[i]
          totalItems++
          // ESTOQUE ÚNICO: quantity é o único saldo físico real (já inclui o que está
          // em posse das revendedoras). qtde_loja_virtual é apenas interruptor 1/0.
          const qtyGeral = rec.getInt('quantity') || 0
          const totalProductQty = qtyGeral

          const invested = rec.getFloat('invested_value') || 0
          const selling = rec.getFloat('selling_price') || 0

          totalQuantity += totalProductQty
          totalInvestedUnit += invested
          totalSellingUnit += selling
          totalInvestedStock += invested * totalProductQty
          totalSellingStock += selling * totalProductQty
        }
        if (records.length < PAGE_SIZE) {
          break
        }
        offset += PAGE_SIZE
      }

      const totalInvested = totalInvestedStock > 0 ? totalInvestedStock : totalInvestedUnit
      const totalSelling = totalSellingStock > 0 ? totalSellingStock : totalSellingUnit
      const totalProfit = totalSelling - totalInvested
      const totalProfitUnit = totalSellingUnit - totalInvestedUnit
      const totalProfitStock = totalSellingStock - totalInvestedStock

      return e.json(200, {
        total_invested: totalInvested,
        total_selling: totalSelling,
        total_profit: totalProfit,
        total_invested_unit: totalInvestedUnit,
        total_selling_unit: totalSellingUnit,
        total_invested_stock: totalInvestedStock,
        total_selling_stock: totalSellingStock,
        total_profit_unit: totalProfitUnit,
        total_profit_stock: totalProfitStock,
        total_stock_pieces: totalQuantity,
        total_items: totalItems,
      })
    } catch (err) {
      console.log('Erro ao calcular totais de produtos:', err.message)
      return e.json(500, { error: err.message })
    }
  },
  $apis.requireAuth(),
)
