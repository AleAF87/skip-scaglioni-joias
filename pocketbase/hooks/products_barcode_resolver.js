// Endpoint de backend para resolução de códigos de barras (Opção A Tecson)
// Regra:
// 1. Procurar primeiro a combinação exata número + variação (ex.: "8112 N14" -> code=8112, variacao=N14, ou codigo_barras='8112 N14')
// 2. Se a leitura for apenas número (ex.: "8112"), retorna match direto quando bate em UM ÚNICO
//    registro de produto — MESMO que o campo variacao tenha TEXTO (v0.0.406: texto no campo
//    variacao não é variação selecionável; o import de revendedora grava o sufixo do COD_PRODUTO
//    como texto lá, regra v0.0.304, e isso não pode bloquear a leitura do número puro).
//    Ambiguidade apenas quando: (a) múltiplos registros de produto compartilham o código, ou
//    (b) existem variações REAIS cadastradas em product_variations — nesse caso a proteção
//    permanece (nunca debitar variação errada).
// 3. Suporta leitura por GET (?query=...) e POST ({ query: '...' })
// 4. Retorna { matched: true, product: {...}, resolution: 'exact_code_and_variation' | 'exact_code_without_variation' }
//    ou { matched: false, ambiguous: true, reason: 'multiple_variations', variations: [...], product_count: N }
//    ou { matched: false, reason: 'not_found' }

routerAdd(
  'POST',
  '/backend/v1/products/resolve-barcode',
  (e) => {
    const sanitizeProduct = (record) => ({
      id: record.id,
      photos: record.getStringSlice('photos') || [],
      produto_id: record.getString('produto_id'),
      code: record.getString('code'),
      variacao: record.getString('variacao') || '',
      codigo_barras: record.getString('codigo_barras'),
      codigo_barras_tecson: record.getString('codigo_barras_tecson'),
      nome_produto: record.getString('nome_produto'),
      description: record.getString('description'),
      selling_price: record.getFloat('selling_price'),
      custo_unitario: record.getFloat('custo_unitario'),
      quantity: record.getInt('quantity'),
      qtde_inicial: record.getInt('qtde_inicial'),
      qtde_loja_virtual: record.getBool('qtde_loja_virtual') ? 1 : 0,
      status: record.getString('status'),
      image_url: record.getString('image_url'),
      fornecedor: record.getString('fornecedor'),
    })

    // Normalização tolerante para comparação: minúsculas, sem acentos,
    // espaços/traços/underscores colapsados em um único espaço.
    const normalizeForCompare = (s) =>
      String(s)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[\s\-_]+/g, ' ')
        .trim()

    const resolveInDb = (rawInput) => {
      // Normaliza espaços múltiplos e também aceita hífen/underscore como
      // separador quando o prefixo é numérico (ex.: "1106-V1" = "1106 V1").
      const normalized = String(rawInput).trim().replace(/\s+/g, ' ')
      let numPart = normalized
      let varPart = ''

      const spaceSplit = normalized.indexOf(' ')
      if (spaceSplit !== -1) {
        numPart = normalized.slice(0, spaceSplit).trim()
        varPart = normalized.slice(spaceSplit + 1).trim()
      } else {
        const hyphenSplit = normalized.match(/^(\d+)[\-_](.+)$/)
        if (hyphenSplit) {
          numPart = hyphenSplit[1].trim()
          varPart = hyphenSplit[2].trim()
        }
      }
      const varPartNorm = normalizeForCompare(varPart)

      const cleanNum = numPart.replace(/^0+/, '') || (numPart ? '0' : '')
      const fullBarcodeClean = varPart ? cleanNum + ' ' + varPart : cleanNum
      const escapeFilter = (str) => String(str).replace(/'/g, "\\'")

      // PASSO 1: Se tem variação explícita na leitura
      if (varPart) {
        const filterExact =
          "code = '" + escapeFilter(cleanNum) + "' && variacao = '" + escapeFilter(varPart) + "'"
        const exactRecords = $app.findRecordsByFilter('products', filterExact, '-created', 1, 0)
        if (exactRecords && exactRecords.length > 0) {
          return {
            matched: true,
            resolution: 'exact_code_and_variation',
            product: sanitizeProduct(exactRecords[0]),
          }
        }

        const filterBarcode =
          "codigo_barras = '" +
          escapeFilter(fullBarcodeClean) +
          "' || codigo_barras_tecson = '" +
          escapeFilter(fullBarcodeClean) +
          "'"
        const barcodeRecords = $app.findRecordsByFilter('products', filterBarcode, '-created', 1, 0)
        if (barcodeRecords && barcodeRecords.length > 0) {
          return {
            matched: true,
            resolution: 'exact_barcode_field',
            product: sanitizeProduct(barcodeRecords[0]),
          }
        }

        // Variações criadas no cadastro novo vivem em product_variations
        // (não em products.variacao). Portanto o código completo também deve
        // resolver a variação filha, mantendo o produto-pai como referência.
        const parentRecords = $app.findRecordsByFilter(
          'products',
          "code = '" + escapeFilter(cleanNum) + "'",
          '-created',
          50,
          0,
        )
        for (let pi = 0; pi < parentRecords.length; pi++) {
          const parent = parentRecords[pi]
          const manualVars = $app.findRecordsByFilter(
            'product_variations',
            "product = '" + escapeFilter(parent.id) + "'",
            '',
            50,
            0,
          )
          for (let vi = 0; vi < manualVars.length; vi++) {
            const manual = manualVars[vi]
            let attrs = {}
            try {
              attrs = JSON.parse(manual.getString('attributes') || '{}')
            } catch (_) {}
            // Rótulo canônico no MESMO formato impresso na etiqueta
            // (formatVariationAttributeLabel): "Chave Valor" por atributo,
            // " / " entre atributos. Ex.: {"Tamanho":"p"} -> "Tamanho p".
            const entries = Object.keys(attrs)
              .filter((k) => String(attrs[k]).trim() !== '')
              .map((k) => [String(k).trim(), String(attrs[k]).trim()])
            const labelValue = entries.map((en) => en[1]).join(' / ')
            const labelKv = entries
              .map((en) => {
                const keyNorm = normalizeForCompare(en[0])
                if (!en[0] || keyNorm === 'variacao') return en[1]
                if (en[1].toLowerCase().indexOf(en[0].toLowerCase()) !== -1) return en[1]
                return en[0] + ' ' + en[1]
              })
              .join(' / ')
            const label = labelValue || manual.getString('sku')
            const canonicalLabel = labelKv || label
            const skuField = manual.getString('sku')
            const skuSuffix = skuField.replace(new RegExp('^' + cleanNum + '[\\s\\-_]+'), '')
            // Formas aceitas na leitura (todas case/acento/espaço-tolerantes):
            // "1106 p" (valor), "1106 Tamanho p" (rótulo), "1106 V1" / "1106-V1" (sufixo/SKU).
            const suffixCandidates = [labelValue, labelKv, skuField, skuSuffix]
            const isSuffixMatch = suffixCandidates.some(
              (c) => c && normalizeForCompare(c) === varPartNorm,
            )
            const isFullSkuMatch =
              skuField && normalizeForCompare(skuField) === normalizeForCompare(fullBarcodeClean)
            if (isSuffixMatch || isFullSkuMatch) {
              const selected = sanitizeProduct(parent)
              selected.variacao = canonicalLabel
              selected.codigo_barras = cleanNum + ' ' + canonicalLabel
              selected.quantity = manual.getInt('quantity')
              selected.selling_price = manual.getFloat('price') || selected.selling_price
              selected.selected_variation_id = manual.id
              selected.selected_variation_sku = manual.getString('sku')
              selected.selected_variation = {
                id: manual.id,
                sku: manual.getString('sku'),
                attributes: attrs,
                quantity: manual.getInt('quantity'),
                price: manual.getFloat('price'),
              }
              return { matched: true, resolution: 'exact_manual_variation', product: selected }
            }
          }
        }
      }

      // PASSO 2: Entrada é só número ou variação não bateu
      const filterByCode = "code = '" + escapeFilter(cleanNum) + "'"
      const codeMatches = $app.findRecordsByFilter('products', filterByCode, 'variacao', 50, 0)

      if (codeMatches && codeMatches.length > 0) {
        // Variações REAIS do cadastro novo (product_variations): bloquear o
        // código-pai e listar opções — proteção mantida (v0.0.406).
        const manualVariationList = []
        for (let pi = 0; pi < codeMatches.length; pi++) {
          const parent = codeMatches[pi]
          const manualVars = $app.findRecordsByFilter(
            'product_variations',
            "product = '" + escapeFilter(parent.id) + "'",
            '',
            50,
            0,
          )
          for (let vi = 0; vi < manualVars.length; vi++) {
            const manual = manualVars[vi]
            let attrs = {}
            try {
              attrs = JSON.parse(manual.getString('attributes') || '{}')
            } catch (_) {}
            const values = Object.keys(attrs).map((k) => String(attrs[k]).trim())
            const label = values.join(' / ') || manual.getString('sku')
            manualVariationList.push({
              id: parent.id,
              variation_id: manual.id,
              variation_sku: manual.getString('sku'),
              code: cleanNum,
              variacao: label,
              attributes: attrs,
              description: parent.getString('description') || parent.getString('nome_produto'),
              selling_price: manual.getFloat('price') || parent.getFloat('selling_price'),
              quantity: manual.getInt('quantity'),
              codigo_barras: cleanNum + ' ' + label,
            })
          }
        }
        if (manualVariationList.length > 0) {
          return {
            matched: false,
            ambiguous: true,
            reason: 'multiple_variations',
            message:
              'O código ' +
              cleanNum +
              ' possui variações cadastradas. Leia ou selecione a variação específica.',
            code: cleanNum,
            variations: manualVariationList,
            product_count: manualVariationList.length,
          }
        }

        // v0.0.406 — Texto no campo variacao NÃO é variação selecionável (o
        // import de revendedora grava o sufixo do COD_PRODUTO como texto lá,
        // regra v0.0.304). Código batendo em UM ÚNICO registro de produto =
        // match direto, mesmo com texto na variacao.
        if (codeMatches.length === 1) {
          return {
            matched: true,
            resolution: 'exact_code_without_variation',
            product: sanitizeProduct(codeMatches[0]),
          }
        }

        // Ambiguidade real: MÚLTIPLOS registros de produto compartilham o
        // código — lista as opções para o usuário escolher (nunca debitar a
        // peça errada).
        const variationList = codeMatches.map((p) => ({
          id: p.id,
          code: p.getString('code'),
          variacao: p.getString('variacao') || '(sem variação)',
          description: p.getString('description') || p.getString('nome_produto'),
          selling_price: p.getFloat('selling_price'),
          quantity: p.getInt('quantity'),
          codigo_barras: p.getString('codigo_barras'),
        }))

        return {
          matched: false,
          ambiguous: true,
          reason: 'multiple_variations',
          message:
            'O código ' +
            cleanNum +
            ' possui múltiplos produtos com este código. Selecione o correto.',
          code: cleanNum,
          variations: variationList,
          product_count: codeMatches.length,
        }
      }

      // PASSO 3: Fallback por id, sku_interno, sku_novo ou id_tecson
      const filterFallback =
        "id = '" +
        escapeFilter(normalized) +
        "' || sku_novo = '" +
        escapeFilter(cleanNum) +
        "' || sku_interno = '" +
        escapeFilter(cleanNum) +
        "' || id_tecson = '" +
        escapeFilter(normalized) +
        "'"
      const fallbackMatches = $app.findRecordsByFilter('products', filterFallback, '-created', 1, 0)
      if (fallbackMatches && fallbackMatches.length > 0) {
        return {
          matched: true,
          resolution: 'fallback_identifier',
          product: sanitizeProduct(fallbackMatches[0]),
        }
      }

      return {
        matched: false,
        ambiguous: false,
        reason: 'not_found',
        message: 'Nenhum produto encontrado para o código informado: ' + rawInput,
      }
    }

    try {
      const authUser = e.auth
      if (!authUser) {
        return e.json(401, { error: 'Não autorizado.' })
      }

      const body = e.requestInfo().body || {}
      const rawQuery = (body.query || body.barcode || body.code || '').trim()

      if (!rawQuery) {
        return e.json(400, { error: 'Parâmetro query/barcode é obrigatório.' })
      }

      const result = resolveInDb(rawQuery)
      return e.json(200, result)
    } catch (err) {
      console.log('Erro em POST resolve-barcode:', err.message)
      return e.json(500, { error: 'Falha ao resolver código de barras: ' + err.message })
    }
  },
  $apis.requireAuth(),
)

routerAdd(
  'GET',
  '/backend/v1/products/resolve-barcode',
  (e) => {
    const sanitizeProduct = (record) => ({
      id: record.id,
      photos: record.getStringSlice('photos') || [],
      produto_id: record.getString('produto_id'),
      code: record.getString('code'),
      variacao: record.getString('variacao') || '',
      codigo_barras: record.getString('codigo_barras'),
      codigo_barras_tecson: record.getString('codigo_barras_tecson'),
      nome_produto: record.getString('nome_produto'),
      description: record.getString('description'),
      selling_price: record.getFloat('selling_price'),
      custo_unitario: record.getFloat('custo_unitario'),
      quantity: record.getInt('quantity'),
      qtde_inicial: record.getInt('qtde_inicial'),
      qtde_loja_virtual: record.getBool('qtde_loja_virtual') ? 1 : 0,
      status: record.getString('status'),
      image_url: record.getString('image_url'),
      fornecedor: record.getString('fornecedor'),
    })

    // Normalização tolerante para comparação: minúsculas, sem acentos,
    // espaços/traços/underscores colapsados em um único espaço.
    const normalizeForCompare = (s) =>
      String(s)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[\s\-_]+/g, ' ')
        .trim()

    const resolveInDb = (rawInput) => {
      // Normaliza espaços múltiplos e também aceita hífen/underscore como
      // separador quando o prefixo é numérico (ex.: "1106-V1" = "1106 V1").
      const normalized = String(rawInput).trim().replace(/\s+/g, ' ')
      let numPart = normalized
      let varPart = ''

      const spaceSplit = normalized.indexOf(' ')
      if (spaceSplit !== -1) {
        numPart = normalized.slice(0, spaceSplit).trim()
        varPart = normalized.slice(spaceSplit + 1).trim()
      } else {
        const hyphenSplit = normalized.match(/^(\d+)[\-_](.+)$/)
        if (hyphenSplit) {
          numPart = hyphenSplit[1].trim()
          varPart = hyphenSplit[2].trim()
        }
      }
      const varPartNorm = normalizeForCompare(varPart)

      const cleanNum = numPart.replace(/^0+/, '') || (numPart ? '0' : '')
      const fullBarcodeClean = varPart ? cleanNum + ' ' + varPart : cleanNum
      const escapeFilter = (str) => String(str).replace(/'/g, "\\'")

      if (varPart) {
        const filterExact =
          "code = '" + escapeFilter(cleanNum) + "' && variacao = '" + escapeFilter(varPart) + "'"
        const exactRecords = $app.findRecordsByFilter('products', filterExact, '-created', 1, 0)
        if (exactRecords && exactRecords.length > 0) {
          return {
            matched: true,
            resolution: 'exact_code_and_variation',
            product: sanitizeProduct(exactRecords[0]),
          }
        }

        const filterBarcode =
          "codigo_barras = '" +
          escapeFilter(fullBarcodeClean) +
          "' || codigo_barras_tecson = '" +
          escapeFilter(fullBarcodeClean) +
          "'"
        const barcodeRecords = $app.findRecordsByFilter('products', filterBarcode, '-created', 1, 0)
        if (barcodeRecords && barcodeRecords.length > 0) {
          return {
            matched: true,
            resolution: 'exact_barcode_field',
            product: sanitizeProduct(barcodeRecords[0]),
          }
        }

        const parentRecords = $app.findRecordsByFilter(
          'products',
          "code = '" + escapeFilter(cleanNum) + "'",
          '-created',
          50,
          0,
        )
        for (let pi = 0; pi < parentRecords.length; pi++) {
          const parent = parentRecords[pi]
          const manualVars = $app.findRecordsByFilter(
            'product_variations',
            "product = '" + escapeFilter(parent.id) + "'",
            '',
            50,
            0,
          )
          for (let vi = 0; vi < manualVars.length; vi++) {
            const manual = manualVars[vi]
            let attrs = {}
            try {
              attrs = JSON.parse(manual.getString('attributes') || '{}')
            } catch (_) {}
            // Rótulo canônico no MESMO formato impresso na etiqueta
            // (formatVariationAttributeLabel): "Chave Valor" por atributo,
            // " / " entre atributos. Ex.: {"Tamanho":"p"} -> "Tamanho p".
            const entries = Object.keys(attrs)
              .filter((k) => String(attrs[k]).trim() !== '')
              .map((k) => [String(k).trim(), String(attrs[k]).trim()])
            const labelValue = entries.map((en) => en[1]).join(' / ')
            const labelKv = entries
              .map((en) => {
                const keyNorm = normalizeForCompare(en[0])
                if (!en[0] || keyNorm === 'variacao') return en[1]
                if (en[1].toLowerCase().indexOf(en[0].toLowerCase()) !== -1) return en[1]
                return en[0] + ' ' + en[1]
              })
              .join(' / ')
            const label = labelValue || manual.getString('sku')
            const canonicalLabel = labelKv || label
            const skuField = manual.getString('sku')
            const skuSuffix = skuField.replace(new RegExp('^' + cleanNum + '[\\s\\-_]+'), '')
            // Formas aceitas na leitura (todas case/acento/espaço-tolerantes):
            // "1106 p" (valor), "1106 Tamanho p" (rótulo), "1106 V1" / "1106-V1" (sufixo/SKU).
            const suffixCandidates = [labelValue, labelKv, skuField, skuSuffix]
            const isSuffixMatch = suffixCandidates.some(
              (c) => c && normalizeForCompare(c) === varPartNorm,
            )
            const isFullSkuMatch =
              skuField && normalizeForCompare(skuField) === normalizeForCompare(fullBarcodeClean)
            if (isSuffixMatch || isFullSkuMatch) {
              const selected = sanitizeProduct(parent)
              selected.variacao = canonicalLabel
              selected.codigo_barras = cleanNum + ' ' + canonicalLabel
              selected.quantity = manual.getInt('quantity')
              selected.selling_price = manual.getFloat('price') || selected.selling_price
              selected.selected_variation_id = manual.id
              selected.selected_variation_sku = manual.getString('sku')
              selected.selected_variation = {
                id: manual.id,
                sku: manual.getString('sku'),
                attributes: attrs,
                quantity: manual.getInt('quantity'),
                price: manual.getFloat('price'),
              }
              return { matched: true, resolution: 'exact_manual_variation', product: selected }
            }
          }
        }
      }

      const filterByCode = "code = '" + escapeFilter(cleanNum) + "'"
      const codeMatches = $app.findRecordsByFilter('products', filterByCode, 'variacao', 50, 0)

      if (codeMatches && codeMatches.length > 0) {
        // Variações REAIS do cadastro novo (product_variations): bloquear o
        // código-pai e listar opções — proteção mantida (v0.0.406).
        const manualVariationList = []
        for (let pi = 0; pi < codeMatches.length; pi++) {
          const parent = codeMatches[pi]
          const manualVars = $app.findRecordsByFilter(
            'product_variations',
            "product = '" + escapeFilter(parent.id) + "'",
            '',
            50,
            0,
          )
          for (let vi = 0; vi < manualVars.length; vi++) {
            const manual = manualVars[vi]
            let attrs = {}
            try {
              attrs = JSON.parse(manual.getString('attributes') || '{}')
            } catch (_) {}
            const values = Object.keys(attrs).map((k) => String(attrs[k]).trim())
            const label = values.join(' / ') || manual.getString('sku')
            manualVariationList.push({
              id: parent.id,
              variation_id: manual.id,
              variation_sku: manual.getString('sku'),
              code: cleanNum,
              variacao: label,
              attributes: attrs,
              description: parent.getString('description') || parent.getString('nome_produto'),
              selling_price: manual.getFloat('price') || parent.getFloat('selling_price'),
              quantity: manual.getInt('quantity'),
              codigo_barras: cleanNum + ' ' + label,
            })
          }
        }
        if (manualVariationList.length > 0) {
          return {
            matched: false,
            ambiguous: true,
            reason: 'multiple_variations',
            message:
              'O código ' +
              cleanNum +
              ' possui variações cadastradas. Leia ou selecione a variação específica.',
            code: cleanNum,
            variations: manualVariationList,
            product_count: manualVariationList.length,
          }
        }

        // v0.0.406 — Texto no campo variacao NÃO é variação selecionável (o
        // import de revendedora grava o sufixo do COD_PRODUTO como texto lá,
        // regra v0.0.304). Código batendo em UM ÚNICO registro de produto =
        // match direto, mesmo com texto na variacao.
        if (codeMatches.length === 1) {
          return {
            matched: true,
            resolution: 'exact_code_without_variation',
            product: sanitizeProduct(codeMatches[0]),
          }
        }

        // Ambiguidade real: MÚLTIPLOS registros de produto compartilham o
        // código — lista as opções para o usuário escolher (nunca debitar a
        // peça errada).
        const variationList = codeMatches.map((p) => ({
          id: p.id,
          code: p.getString('code'),
          variacao: p.getString('variacao') || '(sem variação)',
          description: p.getString('description') || p.getString('nome_produto'),
          selling_price: p.getFloat('selling_price'),
          quantity: p.getInt('quantity'),
          codigo_barras: p.getString('codigo_barras'),
        }))

        return {
          matched: false,
          ambiguous: true,
          reason: 'multiple_variations',
          message:
            'O código ' +
            cleanNum +
            ' possui múltiplos produtos com este código. Selecione o correto.',
          code: cleanNum,
          variations: variationList,
          product_count: codeMatches.length,
        }
      }

      const filterFallback =
        "id = '" +
        escapeFilter(normalized) +
        "' || sku_novo = '" +
        escapeFilter(cleanNum) +
        "' || sku_interno = '" +
        escapeFilter(cleanNum) +
        "' || id_tecson = '" +
        escapeFilter(normalized) +
        "'"
      const fallbackMatches = $app.findRecordsByFilter('products', filterFallback, '-created', 1, 0)
      if (fallbackMatches && fallbackMatches.length > 0) {
        return {
          matched: true,
          resolution: 'fallback_identifier',
          product: sanitizeProduct(fallbackMatches[0]),
        }
      }

      return {
        matched: false,
        ambiguous: false,
        reason: 'not_found',
        message: 'Nenhum produto encontrado para o código informado: ' + rawInput,
      }
    }

    try {
      const authUser = e.auth
      if (!authUser) {
        return e.json(401, { error: 'Não autorizado.' })
      }

      const queryParam = (
        e.request.url.query().get('query') ||
        e.request.url.query().get('code') ||
        ''
      ).trim()

      if (!queryParam) {
        return e.json(400, { error: 'Parâmetro query é obrigatório na URL.' })
      }

      const result = resolveInDb(queryParam)
      return e.json(200, result)
    } catch (err) {
      console.log('Erro em GET resolve-barcode:', err.message)
      return e.json(500, { error: 'Falha ao resolver código de barras: ' + err.message })
    }
  },
  $apis.requireAuth(),
)
