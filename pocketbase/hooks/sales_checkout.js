// Hook for atomic sale completion and inventory deduction
// Lote 2 (v0.0.393): lógica de pagamentos múltiplos/fiado e de log de estoque
// INLINE no corpo do callback — a JSVM do Skip Cloud não permite referenciar
// declarações de nível superior dentro de callbacks.
routerAdd(
  'POST',
  '/backend/v1/sales/checkout',
  (e) => {
    const authUser = e.auth
    if (!authUser) {
      return e.json(401, { error: 'Não autorizado.' })
    }

    const role = authUser.getString('role')
    if (role !== 'superadmin' && role !== 'admin' && role !== 'operator') {
      return e.json(403, { error: 'Apenas administradores e operadores podem concluir vendas.' })
    }

    const body = e.requestInfo().body || {}
    const { customer_id, items, discount = 0, payment_method, installments = 1, sale_id } = body
    const rawPayments = body.payments

    if (!items || !Array.isArray(items) || items.length === 0) {
      return e.json(400, { error: 'O carrinho está vazio.' })
    }

    if (!payment_method) {
      return e.json(400, { error: 'Forma de pagamento é obrigatória.' })
    }

    let finalSaleRecord = null

    try {
      $app.runInTransaction((txApp) => {
        let subtotal = 0

        // 1. Verify stock and lock/update items per origin
        for (let i = 0; i < items.length; i++) {
          const item = items[i]
          const productId = item.product_id
          const qtyToBuy = parseInt(item.quantity, 10)

          if (!productId || isNaN(qtyToBuy) || qtyToBuy <= 0) {
            throw new Error('Item inválido no carrinho.')
          }

          const product = txApp.findRecordById('products', productId)
          const variationId = item.variation_id || ''
          const origin = item.stock_origin || 'general'
          const resellerId = item.reseller_id

          // ESTOQUE ÚNICO: só existem duas origens reais — estoque geral (admin/superadmin,
          // inclusive vendas de e-commerce, que descontam do quantity) e posse de revendedora.
          // 'ecommerce' é aceito por compatibilidade e tratado como estoque geral.
          if (origin !== 'general' && origin !== 'ecommerce') {
            // 'reseller'
            if (role !== 'superadmin' && role !== 'admin') {
              throw new Error(
                'Apenas administradores podem vender produtos em posse de revendedora.',
              )
            }
          }

          if (origin === 'reseller') {
            // Localiza saldo da revendedora
            let stockRec = null
            if (resellerId) {
              const list = txApp.findRecordsByFilter(
                'reseller_stock_items',
                "reseller = '" + resellerId + "' && product = '" + productId + "'",
                '',
                1,
                0,
              )
              if (list.length > 0) stockRec = list[0]
            } else {
              // Se não informou reseller_id específico, busca a primeira revendedora com saldo suficiente
              const list = txApp.findRecordsByFilter(
                'reseller_stock_items',
                "product = '" + productId + "' && quantity >= " + qtyToBuy,
                '-quantity',
                1,
                0,
              )
              if (list.length > 0) stockRec = list[0]
            }

            if (!stockRec) {
              throw new Error(
                'Nenhum saldo em revendedora encontrado para o produto: ' +
                  product.getString('description'),
              )
            }

            const curResellerQty = stockRec.getInt('quantity') || 0
            if (curResellerQty < qtyToBuy) {
              throw new Error(
                'Estoque da revendedora insuficiente para: ' +
                  product.getString('description') +
                  ' (Disponível com revendedora: ' +
                  curResellerQty +
                  ', Solicitado: ' +
                  qtyToBuy +
                  ')',
              )
            }

            const newResellerQty = curResellerQty - qtyToBuy
            stockRec.set('quantity', newResellerQty)
            txApp.save(stockRec)

            // Preenche metadados da revendedora no item caso não estivessem
            if (!item.reseller_id) {
              item.reseller_id = stockRec.getString('reseller')
            }
            try {
              if (!item.reseller_name) {
                const rRec = txApp.findRecordById('resellers', item.reseller_id)
                item.reseller_name = rRec.getString('name')
              }
            } catch (_) {}
          } else {
            // Default: 'general' (estoque físico da loja)
            const currentQty = product.getInt('quantity') || 0

            // Produto com variação: a baixa precisa atingir também a variação
            // específica. O produto-pai continua com o total agregado apenas
            // para compatibilidade com os relatórios existentes.
            if (variationId) {
              const variation = txApp.findRecordById('product_variations', variationId)
              if (variation.getString('product') !== productId) {
                throw new Error('A variação informada não pertence ao produto da venda.')
              }
              const variationQty = variation.getInt('quantity') || 0
              if (variationQty < qtyToBuy) {
                throw new Error(
                  'Estoque insuficiente para a variação selecionada (disponível: ' +
                    variationQty +
                    ').',
                )
              }
              variation.set('quantity', variationQty - qtyToBuy)
              txApp.save(variation)
            } else {
              // Não permite que um cliente da API burle a tela e venda o
              // produto-pai quando existem variações cadastradas.
              const registeredVariations = txApp.findRecordsByFilter(
                'product_variations',
                "product = '" + productId + "'",
                '',
                1,
                0,
              )
              if (registeredVariations.length > 0) {
                throw new Error(
                  'Este produto possui variações. Informe a variação específica para concluir a venda.',
                )
              }
            }

            if (currentQty < qtyToBuy) {
              throw new Error(
                'Estoque insuficiente para o produto: ' +
                  product.getString('description') +
                  ' (Disponível: ' +
                  currentQty +
                  ', Solicitado: ' +
                  qtyToBuy +
                  ')',
              )
            }

            const newQty = currentQty - qtyToBuy
            product.set('quantity', newQty)
            if (newQty === 0) {
              product.set('status', 'unavailable')
            }
            txApp.save(product)
          }

          const unitPrice = parseFloat(item.unit_price) || product.getFloat('selling_price')
          subtotal += unitPrice * qtyToBuy
        }

        const numDiscount = Math.max(0, parseFloat(discount) || 0)
        const total = Math.max(0, subtotal - numDiscount)
        const numInstallments = Math.max(1, parseInt(installments, 10) || 1)
        const installmentValue = Math.round((total / numInstallments) * 100) / 100

        // 2. Generate unique sale code
        const timestamp = new Date().getTime().toString().slice(-6)
        const randomSuffix = Math.floor(1000 + Math.random() * 9000).toString()
        const saleCode = 'VND-' + timestamp + '-' + randomSuffix

        const salesCol = txApp.findCollectionByNameOrId('sales')
        let saleRec

        if (sale_id) {
          // Resume pending sale if id provided
          try {
            saleRec = txApp.findRecordById('sales', sale_id)
          } catch (_) {
            saleRec = new Record(salesCol)
          }
        } else {
          saleRec = new Record(salesCol)
        }

        saleRec.set('code', saleRec.getString('code') || saleCode)
        if (customer_id) saleRec.set('customer', customer_id)
        saleRec.set('status', 'completed')
        saleRec.set('items', JSON.stringify(items))
        saleRec.set('subtotal', subtotal)
        saleRec.set('discount', numDiscount)
        saleRec.set('total', total)
        saleRec.set('payment_method', payment_method)
        saleRec.set('installments', numInstallments)
        saleRec.set('installment_value', installmentValue)
        saleRec.set('operator', authUser.id)

        // Lote 2 (v0.0.392): múltiplos pagamentos + fiado (saldo pendente).
        // `payments` opcional: [{ method, amount, notes }]; sem lista, o total
        // é atribuído à forma `payment_method` (comportamento anterior).
        // Lógica INLINE (JSVM sem helpers de nível superior).
        const payments = []
        if (rawPayments && rawPayments.length > 0) {
          for (let pi = 0; pi < rawPayments.length; pi++) {
            const pay = rawPayments[pi]
            const payAmount = Math.max(0, Math.round((parseFloat(pay.amount) || 0) * 100) / 100)
            if (payAmount <= 0) continue
            payments.push({
              method: pay.method || payment_method || 'pix',
              amount: payAmount,
              notes: pay.notes || '',
            })
          }
        }
        if (payments.length === 0 && payment_method) {
          payments.push({ method: payment_method, amount: total, notes: '' })
        }
        let paidSum = 0
        for (let pi = 0; pi < payments.length; pi++) paidSum += payments[pi].amount
        const paid = Math.round(paidSum * 100) / 100
        const pending = Math.round((total - paid) * 100) / 100
        if (pending > 0 && !customer_id) {
          throw new Error('Venda com saldo pendente (fiado) exige cliente cadastrado.')
        }
        saleRec.set('payments', JSON.stringify(payments))
        saleRec.set('paid_amount', paid)
        saleRec.set('pending_amount', pending)
        if (pending > 0) {
          saleRec.set('is_fiado', true)
          saleRec.set('fiado_due_date', body.fiado_due_date || null)
        }

        // Log de saída de estoque em stock_movements (INLINE). Vendas não tocam
        // products.quantity quando vêm de posse de revendedora — nessas não há
        // log de estoque físico.
        const saleLogCode = saleRec.getString('code') || saleCode
        const movementsCol = txApp.findCollectionByNameOrId('stock_movements')
        for (let mi = 0; mi < items.length; mi++) {
          const mvItem = items[mi]
          try {
            if (mvItem.stock_origin === 'reseller') continue
            const mvProductId = mvItem.product_id
            if (!mvProductId) continue
            const mvProd = txApp.findRecordById('products', mvProductId)
            const mvPrev = mvProd.getInt('quantity') || 0
            const mvQty = parseInt(mvItem.quantity, 10) || 0
            if (mvQty <= 0) continue
            const mov = new Record(movementsCol)
            mov.set('product', mvProductId)
            mov.set('tipo', 'saida')
            mov.set('quantidade_anterior', mvPrev)
            mov.set('quantidade_nova', mvPrev + mvQty)
            mov.set('diferenca', mvQty)
            mov.set('origem', 'venda_pdv')
            mov.set('operador', authUser.id)
            mov.set('observacao', 'Venda ' + saleLogCode)
            txApp.save(mov)
          } catch (movErr) {
            console.log('stock_movements venda: falha no log: ' + movErr)
          }
        }

        txApp.save(saleRec)
        finalSaleRecord = saleRec
      })

      return e.json(200, {
        success: true,
        sale_id: finalSaleRecord.id,
        code: finalSaleRecord.getString('code'),
        total: finalSaleRecord.getFloat('total'),
        subtotal: finalSaleRecord.getFloat('subtotal'),
        payment_method: finalSaleRecord.getString('payment_method'),
        installments: finalSaleRecord.getInt('installments'),
        installment_value: finalSaleRecord.getFloat('installment_value'),
      })
    } catch (err) {
      console.log('Erro no checkout da venda:', err.message)
      return e.json(400, { error: err.message || 'Falha ao processar venda.' })
    }
  },
  $apis.requireAuth(),
)
