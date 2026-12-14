// Ferramentas de teste (superadmin) — geração e limpeza de dados de teste.
// Rota 1: GET/POST /backend/v1/test-data/generate  (cria N produtos "Teste NN")
// Rota 2: GET /backend/v1/test-data/preview        (prévia do que a limpeza apagaria)
// Rota 3: POST /backend/v1/test-data/cleanup       (executa a limpeza após confirmação)
//
// JSVM do Skip Cloud: SEM require local/global, SEM object spread, SEM specifier
// de módulo Node (nem em comentários). Padrão dos hooks existentes: $app via
// parâmetro, funções puras inline nos handlers, rotas com $apis.requireAuth() +
// checagem de cargo 'superadmin' dentro do handler (usuário do app, não superusuário do PB).
//
// Nome do produto (mesma regra do StockInventory): p.nome_produto || p.description.
// Teste identificado por: nome começando com "Teste" (Teste 01, Teste 02, ...).

// ---------- Handlers ----------
// ATENÇÃO (JSVM do Skip Cloud): callbacks do routerAdd rodam em um pool de VM
// separado — helpers declarados no topo do arquivo NÃO são visíveis dentro dos
// handlers. Por isso cada função auxiliar é redeclarada dentro do callback que
// a usa.

// POST/GET /backend/v1/test-data/generate?count=80
routerAdd(
  'GET',
  '/backend/v1/test-data/generate',
  (e) => {
    const info = e.requestInfo()
    if (!info.auth || info.auth.get('role') !== 'superadmin') {
      return e.json(403, { error: 'Acesso restrito ao Super Administrador.' })
    }

    let count = 80
    try {
      const q = info.query || {}
      const body = info.body || {}
      const raw = Number(q.count || body.count || 80)
      if (!isNaN(raw) && raw > 0) count = Math.min(Math.floor(raw), 500)
    } catch (_) {}

    // Tipos e metais já cadastrados (cadastros auxiliares): 1 de cada por peça
    const tipos = []
    const metais = []
    try {
      const tRecs = $app.findRecordsByFilter('product_types', '', '', 500, 0)
      for (let i = 0; i < tRecs.length; i++) tipos.push(tRecs[i].getString('name'))
    } catch (_) {}
    try {
      const mRecs = $app.findRecordsByFilter('product_materials', '', '', 500, 0)
      for (let i = 0; i < mRecs.length; i++) metais.push(mRecs[i].getString('name'))
    } catch (_) {}
    if (tipos.length === 0) tipos.push('Anel')
    if (metais.length === 0) metais.push('Prata')

    const rnd = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min
    const pad = (n) => (n < 10 ? '0' + n : String(n))

    let created = 0
    for (let i = 1; i <= count; i++) {
      const nome = 'Teste ' + pad(i)
      const custo = rnd(80, 600)
      const margem = 1.3 + Math.random() * 0.7 // 30% a 100% de margem
      const venda = Math.round(custo * margem * 100) / 100
      const estoque = rnd(1, 5)

      try {
        $app.runInTransaction((txApp) => {
          // Piso 1000, próximo 1001, pulando números já ocupados (regra products_code_sequence)
          let currentSeq = 1000
          let seqRec = null
          try {
            seqRec = txApp.findFirstRecordByFilter('app_sequences', "name = 'product_numeric_code'")
            if (seqRec) {
              const valFromDb = seqRec.getInt('current_value') || 0
              if (valFromDb > currentSeq) currentSeq = valFromDb
            }
          } catch (_) {}

          const usedNumericSet = {}
          try {
            let page = 1
            while (true) {
              const prodRecords = txApp.findRecordsByFilter(
                'products',
                '',
                '',
                1000,
                (page - 1) * 1000,
              )
              if (!prodRecords || prodRecords.length === 0) break
              for (let k = 0; k < prodRecords.length; k++) {
                const r = prodRecords[k]
                const checkFields = [
                  r.getString('code'),
                  r.getString('sku_novo'),
                  r.getString('codigo_barras_tecson'),
                  r.getString('codigo_produto_tecson'),
                  r.getString('codigo_barras'),
                  r.getString('sku_interno'),
                ]
                for (let j = 0; j < checkFields.length; j++) {
                  const f = (checkFields[j] || '').trim()
                  if (/^\d+$/.test(f)) {
                    const num = parseInt(f, 10)
                    if (!isNaN(num)) usedNumericSet[num] = true
                  }
                }
              }
              if (prodRecords.length < 1000) break
              page++
            }
          } catch (_) {}

          let candidate = currentSeq + 1
          if (candidate < 1001) candidate = 1001
          while (usedNumericSet[candidate]) candidate++
          const nextVal = candidate
          const formattedCode = String(nextVal)

          if (seqRec) {
            seqRec.set('current_value', nextVal)
            txApp.save(seqRec)
          } else {
            try {
              const seqCol = txApp.findCollectionByNameOrId('app_sequences')
              const newSeqRec = new Record(seqCol)
              newSeqRec.set('name', 'product_numeric_code')
              newSeqRec.set('current_value', nextVal)
              txApp.save(newSeqRec)
            } catch (_) {}
          }

          const col = txApp.findCollectionByNameOrId('products')
          const rec = new Record(col)
          rec.set('code', formattedCode)
          rec.set('sku_novo', formattedCode)
          rec.set('sku_interno', formattedCode)
          rec.set('codigo_barras', formattedCode)
          rec.set('nome_produto', nome)
          rec.set('description', nome)
          const tipoSorteado = tipos[rnd(0, tipos.length - 1)]
          const metalSorteado = metais[rnd(0, metais.length - 1)]
          try {
            const tRec = txApp.findFirstRecordByFilter(
              'product_types',
              "name = '" + tipoSorteado.replace(/'/g, "\\'") + "'",
            )
            if (tRec) rec.set('type', tRec.id)
          } catch (_) {}
          try {
            const mRec = txApp.findFirstRecordByFilter(
              'product_materials',
              "name = '" + metalSorteado.replace(/'/g, "\\'") + "'",
            )
            if (mRec) rec.set('material', mRec.id)
          } catch (_) {}
          const auds = ['feminino', 'masculino', 'unissex']
          rec.set('target_audience', auds[rnd(0, 2)])
          try {
            const sizeRecs = txApp.findRecordsByFilter('product_sizes', '', '', 500, 0)
            if (sizeRecs.length > 0) rec.set('size', sizeRecs[rnd(0, sizeRecs.length - 1)].id)
          } catch (_) {}
          rec.set('invested_value', custo)
          rec.set('custo_unitario', custo)
          rec.set('selling_price', venda)
          rec.set('quantity', estoque)
          rec.set('qtde_inicial', estoque)
          rec.set('minimum_quantity', Math.max(1, Math.round(estoque * 0.3)))
          rec.set('status', 'available')
          rec.set('ativo_interno', true)
          rec.set('publicar_no_ecommerce', false)

          // Movimentação de ENTRADA vinculada (origem 'geracao_teste') — a limpeza
          // encontra e remove estas também.
          txApp.save(rec)

          const movCol = txApp.findCollectionByNameOrId('stock_movements')
          const mov = new Record(movCol)
          mov.set('product', rec.id)
          mov.set('tipo', 'entrada')
          mov.set('quantidade_anterior', 0)
          mov.set('quantidade_nova', estoque)
          mov.set('diferenca', estoque)
          mov.set('origem', 'geracao_teste')
          mov.set('operador', info.auth.id)
          mov.set('observacao', 'Entrada inicial — produto de teste (geração automática)')
          txApp.save(mov)

          created++
        })
      } catch (err) {
        console.log('Falha ao gerar produto de teste ' + nome + ':', err.message)
      }
    }

    return e.json(200, { created: created, requested: count })
  },
  $apis.requireAuth(),
)

// GET /backend/v1/test-data/preview — contagem de tudo que a limpeza apagaria
routerAdd(
  'GET',
  '/backend/v1/test-data/preview',
  (e) => {
    const info = e.requestInfo()
    if (!info.auth || info.auth.get('role') !== 'superadmin') {
      return e.json(403, { error: 'Acesso restrito ao Super Administrador.' })
    }

    const tdNomeProduto = (p) => {
      const nome = String((p && (p.getString ? p.getString('nome_produto') : p.nome_produto)) || '')
      const desc = String((p && (p.getString ? p.getString('description') : p.description)) || '')
      return (nome.trim() || desc.trim()).toLowerCase()
    }
    const tdIsTestProduct = (p) => tdNomeProduto(p).indexOf('teste') === 0
    const tdCollectItemProductIds = (items, out) => {
      const arr = Array.isArray(items) ? items : []
      for (let i = 0; i < arr.length; i++) {
        const it = arr[i]
        if (!it) continue
        const pid = String(it.product_id || it.productId || it.product || it.id || '')
        if (pid) out[pid] = true
      }
    }

    const testIds = []
    try {
      let page = 1
      while (true) {
        const prodRecords = $app.findRecordsByFilter('products', '', '', 1000, (page - 1) * 1000)
        if (!prodRecords || prodRecords.length === 0) break
        for (let i = 0; i < prodRecords.length; i++) {
          if (tdIsTestProduct(prodRecords[i])) testIds.push(prodRecords[i].id)
        }
        if (prodRecords.length < 1000) break
        page++
      }
    } catch (err) {
      console.log('Falha ao listar produtos de teste:', err.message)
    }

    const preview = {
      test_products: testIds.length,
      reseller_sales: 0,
      reseller_deliveries: 0,
      reseller_stock_items: 0,
      reseller_returns: 0,
      reseller_issues: 0,
      reseller_settlement_payments: 0,
      stock_movements: 0,
      customers: 0,
      product_ids: testIds,
    }

    const idFilter = testIds.map((id) => "product = '" + id + "'").join(' || ')

    if (testIds.length > 0) {
      try {
        preview.reseller_stock_items = $app.countRecords('reseller_stock_items', idFilter)
      } catch (_) {}
      try {
        preview.reseller_issues = $app.countRecords('reseller_issues', idFilter)
      } catch (_) {}
      try {
        preview.stock_movements = $app.countRecords('stock_movements', idFilter)
      } catch (_) {}

      // vendas e maletas que tocam os produtos de teste (via items JSON)
      const touchedSales = []
      const touchedDeliveries = []
      try {
        const sales = $app.findRecordsByFilter('reseller_sales', '', '', 10000, 0)
        for (let i = 0; i < sales.length; i++) {
          let ids = {}
          try {
            tdCollectItemProductIds(sales[i].get('items') || [], ids)
          } catch (_) {}
          for (let k = 0; k < testIds.length; k++) {
            if (ids[testIds[k]]) {
              touchedSales.push(sales[i].id)
              break
            }
          }
        }
      } catch (_) {}
      try {
        const dels = $app.findRecordsByFilter('reseller_deliveries', '', '', 10000, 0)
        for (let i = 0; i < dels.length; i++) {
          let ids = {}
          try {
            tdCollectItemProductIds(dels[i].get('items') || [], ids)
          } catch (_) {}
          for (let k = 0; k < testIds.length; k++) {
            if (ids[testIds[k]]) {
              touchedDeliveries.push(dels[i].id)
              break
            }
          }
        }
      } catch (_) {}
      preview.reseller_sales = touchedSales.length
      preview.reseller_deliveries = touchedDeliveries.length

      // devoluções ligadas às vendas/maletas tocadas
      const touchedReturns = []
      try {
        const rets = $app.findRecordsByFilter('reseller_returns', '', '', 10000, 0)
        const salesSet = {}
        for (let i = 0; i < touchedSales.length; i++) salesSet[touchedSales[i]] = true
        const delSet = {}
        for (let i = 0; i < touchedDeliveries.length; i++) delSet[touchedDeliveries[i]] = true
        for (let i = 0; i < rets.length; i++) {
          const r = rets[i]
          let hit = false
          try {
            const dRef = r.getString('delivery_ref') || ''
            if (dRef && delSet[dRef]) hit = true
          } catch (_) {}
          if (!hit) {
            try {
              const relSales = r.get('settlement_sales') || []
              if (Array.isArray(relSales)) {
                for (let k = 0; k < relSales.length; k++) {
                  if (salesSet[String(relSales[k])]) {
                    hit = true
                    break
                  }
                }
              }
            } catch (_) {}
          }
          if (!hit) {
            try {
              const retIds = {}
              tdCollectItemProductIds(r.get('items') || [], retIds)
              for (let k = 0; k < testIds.length; k++) {
                if (retIds[testIds[k]]) {
                  hit = true
                  break
                }
              }
            } catch (_) {}
          }
          if (hit) touchedReturns.push(r.id)
        }
      } catch (_) {}
      preview.reseller_returns = touchedReturns.length

      // pagamentos ligados às devoluções tocadas
      if (touchedReturns.length > 0) {
        const payFilter = touchedReturns.map((id) => "return_ref = '" + id + "'").join(' || ')
        try {
          preview.reseller_settlement_payments = $app.countRecords(
            'reseller_settlement_payments',
            payFilter,
          )
        } catch (_) {}
      }
    }

    // clientes cadastrados durante os testes (nome de teste ou notes marcando teste)
    try {
      preview.customers = $app.countRecords(
        'customers',
        "(name ~ 'Teste' || notes ~ 'dados-de-teste')",
      )
    } catch (_) {}

    return e.json(200, preview)
  },
  $apis.requireAuth(),
)

// POST /backend/v1/test-data/cleanup — executa a limpeza (confirm=true obrigatório)
routerAdd(
  'POST',
  '/backend/v1/test-data/cleanup',
  (e) => {
    const info = e.requestInfo()
    if (!info.auth || info.auth.get('role') !== 'superadmin') {
      return e.json(403, { error: 'Acesso restrito ao Super Administrador.' })
    }

    const tdCollectItemProductIds = (items, out) => {
      const arr = Array.isArray(items) ? items : []
      for (let i = 0; i < arr.length; i++) {
        const it = arr[i]
        if (!it) continue
        const pid = String(it.product_id || it.productId || it.product || it.id || '')
        if (pid) out[pid] = true
      }
    }

    let confirm = false
    try {
      const body = info.body || {}
      confirm = body.confirm === true || body.confirm === 'true'
    } catch (_) {}
    if (!confirm) {
      return e.json(400, { error: 'Confirmação explícita obrigatória (confirm=true).' })
    }

    const testIds = []
    try {
      let page = 1
      while (true) {
        const prodRecords = $app.findRecordsByFilter('products', '', '', 1000, (page - 1) * 1000)
        if (!prodRecords || prodRecords.length === 0) break
        for (let i = 0; i < prodRecords.length; i++) {
          if (tdIsTestProduct(prodRecords[i])) testIds.push(prodRecords[i].id)
        }
        if (prodRecords.length < 1000) break
        page++
      }
    } catch (err) {
      console.log('Falha ao listar produtos de teste p/ limpeza:', err.message)
    }

    const summary = {
      deleted_products: 0,
      deleted_reseller_sales: 0,
      deleted_reseller_deliveries: 0,
      deleted_reseller_stock_items: 0,
      deleted_reseller_returns: 0,
      deleted_reseller_issues: 0,
      deleted_reseller_settlement_payments: 0,
      deleted_stock_movements: 0,
      deleted_customers: 0,
    }

    if (testIds.length === 0) {
      // ainda assim, limpa clientes de teste órfãos
      try {
        const orphanCustomers = $app.findRecordsByFilter(
          'customers',
          "(name ~ 'Teste' || notes ~ 'dados-de-teste')",
          '',
          10000,
          0,
        )
        for (let i = 0; i < orphanCustomers.length; i++) {
          try {
            $app.delete(orphanCustomers[i])
            summary.deleted_customers++
          } catch (_) {}
        }
      } catch (_) {}
      return e.json(200, summary)
    }

    const testSet = {}
    for (let i = 0; i < testIds.length; i++) testSet[testIds[i]] = true

    $app.runInTransaction((txApp) => {
      // 1. Vendas do PDV da revendedora que tocam produtos de teste
      const touchedSales = []
      const saleScaglioniDueByTest = {}
      const saleQtyByTest = {}
      try {
        const sales = txApp.findRecordsByFilter('reseller_sales', '', '', 10000, 0)
        for (let i = 0; i < sales.length; i++) {
          const s = sales[i]
          let items = []
          try {
            items = s.get('items') || []
          } catch (_) {}
          const arr = Array.isArray(items) ? items : []
          let touches = false
          for (let k = 0; k < arr.length; k++) {
            const pid = String(
              (arr[k] && (arr[k].product_id || arr[k].productId || arr[k].product || arr[k].id)) ||
                '',
            )
            if (pid && testSet[pid]) {
              touches = true
              saleQtyByTest[pid] = (saleQtyByTest[pid] || 0) + Number(arr[k].quantity || 0)
              saleScaglioniDueByTest[pid] =
                (saleScaglioniDueByTest[pid] || 0) + Number(arr[k].scaglioni_due || 0)
            }
          }
          if (touches) touchedSales.push(s)
        }
      } catch (_) {}

      // 2. Maletas (deliveries) que tocam produtos de teste
      const touchedDeliveries = []
      try {
        const dels = txApp.findRecordsByFilter('reseller_deliveries', '', '', 10000, 0)
        for (let i = 0; i < dels.length; i++) {
          const d = dels[i]
          let items = []
          try {
            items = d.get('items') || []
          } catch (_) {}
          const arr = Array.isArray(items) ? items : []
          let touches = false
          for (let k = 0; k < arr.length; k++) {
            const pid = String(
              (arr[k] && (arr[k].product_id || arr[k].productId || arr[k].product || arr[k].id)) ||
                '',
            )
            if (pid && testSet[pid]) {
              touches = true
              break
            }
          }
          if (touches) touchedDeliveries.push(d)
        }
      } catch (_) {}

      // 3. Devoluções ligadas às vendas/maletas tocadas
      const touchedReturns = []
      const touchedReturnIds = {}
      try {
        const rets = txApp.findRecordsByFilter('reseller_returns', '', '', 10000, 0)
        const salesSet = {}
        for (let i = 0; i < touchedSales.length; i++) salesSet[touchedSales[i].id] = true
        const delSet = {}
        for (let i = 0; i < touchedDeliveries.length; i++) delSet[touchedDeliveries[i].id] = true
        for (let i = 0; i < rets.length; i++) {
          const r = rets[i]
          let hit = false
          try {
            const dRef = r.getString('delivery_ref') || ''
            if (dRef && delSet[dRef]) hit = true
          } catch (_) {}
          if (!hit) {
            try {
              const relSales = r.get('settlement_sales') || []
              if (Array.isArray(relSales)) {
                for (let k = 0; k < relSales.length; k++) {
                  if (salesSet[String(relSales[k])]) {
                    hit = true
                    break
                  }
                }
              }
            } catch (_) {}
          }
          if (!hit) {
            try {
              const retIds = {}
              tdCollectItemProductIds(r.get('items') || [], retIds)
              for (let k = 0; k < testIds.length; k++) {
                if (retIds[testIds[k]]) {
                  hit = true
                  break
                }
              }
            } catch (_) {}
          }
          if (hit) {
            touchedReturns.push(r)
            touchedReturnIds[r.id] = true
          }
        }
      } catch (_) {}

      // 4. Pagamentos de acerto ligados às devoluções tocadas
      try {
        const pays = txApp.findRecordsByFilter('reseller_settlement_payments', '', '', 10000, 0)
        for (let i = 0; i < pays.length; i++) {
          try {
            const rr = pays[i].getString('return_ref') || ''
            if (rr && touchedReturnIds[rr]) {
              txApp.delete(pays[i])
              summary.deleted_reseller_settlement_payments++
            }
          } catch (_) {}
        }
      } catch (_) {}

      // 5. Devoluções (também devolvem estoque físico que voltou na devolução)
      for (let i = 0; i < touchedReturns.length; i++) {
        const r = touchedReturns[i]
        let items = []
        try {
          items = r.get('items') || []
        } catch (_) {}
        const arr = Array.isArray(items) ? items : []
        for (let k = 0; k < arr.length; k++) {
          const it = arr[k]
          if (!it) continue
          const pid = String(it.product_id || it.productId || it.product || it.id || '')
          // Devolução devolve a peça ao estoque físico; a limpeza da venda/maleta
          // já devolve a posse — aqui só apagamos, sem dupla soma.
          if (pid && testSet[pid]) {
            // nada além do registro em si
          }
        }
        try {
          txApp.delete(r)
          summary.deleted_reseller_returns++
        } catch (_) {}
      }

      // 6. Peças extraviadas / issues vinculadas a produtos de teste — devolvem estoque físico
      try {
        const issues = txApp.findRecordsByFilter('reseller_issues', '', '', 10000, 0)
        for (let i = 0; i < issues.length; i++) {
          const iss = issues[i]
          const pid = iss.getString('product') || ''
          if (pid && testSet[pid]) {
            try {
              txApp.delete(iss)
              summary.deleted_reseller_issues++
            } catch (_) {}
          }
        }
      } catch (_) {}

      // 7. Maletas — apagar (itens de posse são tratados no passo 8)
      for (let i = 0; i < touchedDeliveries.length; i++) {
        try {
          txApp.delete(touchedDeliveries[i])
          summary.deleted_reseller_deliveries++
        } catch (_) {}
      }

      // 8. Itens de posse de produtos de teste — a posse é apagada; como a venda
      // também some, o estoque físico do produto de teste some junto (produto apagado).
      try {
        const stockItems = txApp.findRecordsByFilter('reseller_stock_items', '', '', 10000, 0)
        for (let i = 0; i < stockItems.length; i++) {
          const pid = stockItems[i].getString('product') || ''
          if (pid && testSet[pid]) {
            try {
              txApp.delete(stockItems[i])
              summary.deleted_reseller_stock_items++
            } catch (_) {}
          }
        }
      } catch (_) {}

      // 9. Vendas — apagar (estoque físico dos produtos de teste vai junto com o produto)
      for (let i = 0; i < touchedSales.length; i++) {
        try {
          txApp.delete(touchedSales[i])
          summary.deleted_reseller_sales++
        } catch (_) {}
      }

      // 10. Movimentações de estoque vinculadas a produtos de teste
      try {
        const movs = txApp.findRecordsByFilter('stock_movements', '', '', 10000, 0)
        for (let i = 0; i < movs.length; i++) {
          const pid = movs[i].getString('product') || ''
          if (pid && testSet[pid]) {
            try {
              txApp.delete(movs[i])
              summary.deleted_stock_movements++
            } catch (_) {}
          }
        }
      } catch (_) {}

      // 11. Produtos de teste — apagar por último (relações dependem deles)
      try {
        const prodFilter = testIds.map((id) => "id = '" + id + "'").join(' || ')
        const prods = txApp.findRecordsByFilter('products', prodFilter, '', 10000, 0)
        for (let i = 0; i < prods.length; i++) {
          try {
            txApp.delete(prods[i])
            summary.deleted_products++
          } catch (_) {}
        }
      } catch (_) {}

      // 12. Clientes criados durante os testes
      try {
        const custs = txApp.findRecordsByFilter(
          'customers',
          "(name ~ 'Teste' || notes ~ 'dados-de-teste')",
          '',
          10000,
          0,
        )
        for (let i = 0; i < custs.length; i++) {
          try {
            txApp.delete(custs[i])
            summary.deleted_customers++
          } catch (_) {}
        }
      } catch (_) {}
    })

    return e.json(200, summary)
  },
  $apis.requireAuth(),
)
