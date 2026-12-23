// Hook de importação Tecson → posse de revendedora.
// Chamado pela página /importar-tecson-revendedora com pb.send('/backend/v1/tecson/reseller-import').
// Recebe as linhas JÁ parseadas por cabeçalho no frontend (tecsonCsvParser.ts) e
// executa TUDO-OU-NADA numa única transação (apenas quando dry_run = false).
//
// Regras do modelo invertido (decisão do usuário):
//  - products.quantity = ESTOQUE FÍSICO (gravado/editável)
//  - Total = Físico + soma das posses em reseller_stock_items (calculado, nunca gravado)
//  - Produto existente: aumenta a POSSE da revendedora; Físico não muda
//  - Produto novo: Físico 0, quantidade só na posse, não publicado
//  - CHAVE PRINCIPAL = CODIGO_BARRAS (v0.0.276 — substitui COD_PRODUTO):
//      comparação remove apenas zeros à esquerda ('0000000442497' = '442497');
//      o valor ORIGINAL da Tecson é preservado para auditoria (inclusive zeros).
//      COD_PRODUTO (código Tecson) é dado complementar/origem — NUNCA localiza
//      produto nem vira quantidade. FORNECEDOR é informativo.
//  - IMAGEM (v0.0.285): produto novo → foto baixada SERVER-SIDE da CDN Tecson
//    e gravada no campo photos (upload no PocketBase), com a URL mantida em
//    image_url como referência de origem; produto existente SEM imagem nenhuma
//    (photos vazio e image_url vazio) → photos preenchido com a imagem
//    importada. Produto que JÁ tem foto/photos preenchido NUNCA é tocado.
//    Falha no download de uma foto individual NÃO aborta a importação — o
//    produto entra sem foto e a URL externa fica em image_url como fallback
//    (getProductDisplayPhoto prioriza photos).
//  - Quantidade 0: NÃO cria posse nem altera estoque — só cadastro/mapeamento.
//  - v0.0.397: ESTOQUE INICIAL (qtde_inicial) soma a quantidade importada.
//    Produto existente: qtde_inicial = atual + quantidade (SOMA, nunca
//    sobrescreve — idêntico ao importador de loja). Produto novo criado pela
//    importação: qtde_inicial = quantidade importada (físico continua 0 e
//    quantidade só na posse). Sem backfill retroativo. Alerta de estoque
//    mínimo acompanha (calculado de qtde_inicial).
//  - v0.0.401 (PARTE 2): a importação cria UMA MALETA/entrega em aberto para a
//    revendedora, com TODAS as peças do CSV num BLOCO ÚNICO (o usuário separa
//    blocos depois, na tela), gravada na MESMA transação. Itens da maleta com
//    o PREÇO DO CSV (selling_price), return_deadline = importação + 15 dias
//    (mesmo padrão da tela Nova Entrega), código da sequência compartilhada
//    reseller_movement_seq e blocks_snapshot no formato da tela (seq 1 +
//    piece_ids). A trava "Já importado (mesmo saldo)" foi REMOVIDA — reimportar
//    SEMPRE soma na posse e no Estoque Inicial (decisão do usuário: eles só
//    importam alguns arquivos).
//  - v0.0.279 (BUG CORRIGIDO): dry_run=true executa SOMENTE a validação —
//    nenhum save() é feito. Antes, a prévia gravava produtos/posses de verdade.
//  - JSVM: cada handler roda isolado — tudo duplicado inline aqui.
//    (JSVM: const IMPORT_ORIGIN_TAG é duplicada DENTRO de cada callback —
//    declaração top-level não é visível aos handlers.)

routerAdd(
  'POST',
  '/backend/v1/tecson/reseller-import',
  (e) => {
    const authUser = e.auth
    if (!authUser) return e.json(401, { error: 'Não autorizado.' })

    const role = authUser.getString('role')
    if (role !== 'superadmin' && role !== 'admin') {
      return e.json(403, { error: 'Apenas superadmin/admin podem importar.' })
    }

    // Marcador de origem gravado em TODOS os produtos criados por este import —
    // é ele que a rotina de limpeza usa como filtro (JSVM: declarado inline,
    // dentro do callback, pois top-level não é visível aos handlers).
    const IMPORT_ORIGIN_TAG = 'Migração Tecson — posse de revendedora'

    const body = e.requestInfo().body || {}
    const resellerId = String(body.reseller_id || '')
    const rows = Array.isArray(body.rows) ? body.rows : []
    const dryRun = !!body.dry_run

    if (!resellerId) return e.json(400, { error: 'Revendedora é obrigatória.' })
    if (rows.length === 0) return e.json(400, { error: 'Nenhuma linha para importar.' })

    const result = {
      success: false,
      dry_run: dryRun,
      reseller_id: resellerId,
      products_updated: 0,
      products_created: 0,
      variations_created: 0,
      stock_items_created: 0,
      stock_items_updated: 0,
      photos_attached: 0,
      photos_failed: 0,
      // v0.0.401: maleta criada pela importação (0 quando nada foi importado).
      delivery_created: 0,
      delivery_code: '',
      delivery_pieces: 0,
      delivery_value: 0,
      skipped: [],
    }

    // Código de barras: preserva o ORIGINAL (auditoria, zeros à esquerda) e deriva
    // a chave de comparação removendo APENAS zeros à esquerda.
    const parseBarcode = (raw, normFallback) => {
      const original = String(raw || '').trim()
      if (!original) {
        // Frontend já envia codigo_barras_norm (só zeros à esquerda removidos):
        // usado como fallback da chave quando o original vier vazio.
        const nf = String(normFallback || '').trim()
        return { original: original || nf, key: nf }
      }
      if (!/^\d+$/.test(original)) return { original: original, key: original }
      return { original: original, key: original.replace(/^0+/, '') || '0' }
    }

    // COD_PRODUTO Tecson: complementar. Deriva base + variação (ex.: '631587 37').
    const parseCodProduto = (raw) => {
      const original = String(raw || '')
        .trim()
        .replace(/\s+/g, ' ')
      if (!original) return { original: '', base: '', variation: '' }
      const parts = original.split(' ')
      const baseNum = (parts[0] || '').replace(/\D/g, '')
      const base = baseNum ? baseNum.replace(/^0+/, '') || '0' : ''
      const variation = parts.length > 1 ? parts.slice(1).join(' ') : ''
      return { original: original, base: base, variation: variation }
    }

    const escapeFilter = (s) => String(s).replace(/'/g, "\\'")

    // Foto: baixa a imagem da CDN Tecson SERVER-SIDE (sem CORS) e devolve um
    // arquivo pronto para o campo photos (upload no PocketBase). Máx. 15MB.
    // Qualquer falha devolve null — o produto entra sem foto e a URL externa
    // permanece em image_url como fallback. (APIs JSVM, padrão do
    // products_cdn_photo_migration: $http.send + $filesystem.fileFromBytes.)
    const MAX_PHOTO_BYTES = 15 * 1024 * 1024
    const downloadPhotoFile = (url, productId) => {
      if (!url) return null
      try {
        const res = $http.send({ url: url, method: 'GET', timeout: 60 })
        if (res.statusCode !== 200 || !res.body || res.body.length === 0) {
          console.log('tecson/import foto: HTTP ' + res.statusCode + ' em ' + url)
          return null
        }
        if (res.body.length > MAX_PHOTO_BYTES) {
          console.log('tecson/import foto: maior que 15MB em ' + url)
          return null
        }
        // Extensão pela URL; default jpg (a CDN serve jpg/png/webp).
        let ext = 'jpg'
        try {
          const name = String(url).split('?')[0].split('#')[0].split('/')
          const last = name[name.length - 1] || ''
          const dot = last.lastIndexOf('.')
          const e2 = dot >= 0 ? last.substring(dot + 1).toLowerCase() : ''
          if (e2 === 'png' || e2 === 'webp' || e2 === 'gif') ext = e2
          else if (e2 === 'jpeg' || e2 === 'jpg') ext = 'jpg'
        } catch (_) {}
        return $filesystem.fileFromBytes(res.body, 'tecson_' + productId + '.' + ext)
      } catch (err) {
        console.log('tecson/import foto: falha em ' + url + ': ' + err.message)
        return null
      }
    }

    // Produto JÁ TEM foto? (photos preenchido ou imagem própria cadastrada).
    // Regra intocável: quem já tem foto não é sobrescrito nem duplicado.
    const productHasPhoto = (p) => {
      try {
        const ph = p.get('photos')
        if (Object.prototype.toString.call(ph) === '[object Array]' && ph.length > 0) return true
      } catch (_) {}
      try {
        if (String(p.getString('image_url') || '').trim() !== '') return true
      } catch (_) {}
      return false
    }
    const normForCompare = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z0-9 ]/g, '')
        .replace(/\s+/g, ' ')
        .trim()

    // Pré-validação fora da transação: agrupa por CÓDIGO DE BARRAS normalizado
    // (+ variação do COD_PRODUTO, quando houver).
    const perBarcode = {}
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      const line = row.line || i + 2
      const bc = parseBarcode(row.codigo_barras, row.codigo_barras_norm)
      if (!bc.key || bc.key === '0') {
        result.skipped.push({
          line: line,
          code: String(row.cod_produto || ''),
          barcode: bc.original,
          reason: 'CODIGO_BARRAS ilegível — é a chave principal da importação.',
        })
        continue
      }
      const qty = parseInt(row.quantity, 10) || 0
      if (qty < 0) {
        result.skipped.push({
          line: line,
          code: String(row.cod_produto || ''),
          barcode: bc.original,
          reason: 'Quantidade negativa.',
        })
        continue
      }
      const cod = parseCodProduto(row.cod_produto)
      const key = bc.key + (cod.variation ? ' | ' + normForCompare(cod.variation) : '')
      if (!perBarcode[key]) {
        perBarcode[key] = {
          barcode_key: bc.key,
          barcode_original: bc.original,
          cod_produto_original: cod.original,
          cod_base: cod.base,
          variation: cod.variation,
          quantity: 0,
          row: row,
        }
      }
      perBarcode[key].quantity += qty
    }

    const validKeys = Object.keys(perBarcode)
    if (validKeys.length === 0) {
      // JSVM: sem spread de objeto ({ ...x } vira __spreadValues, não definido
      // no handler isolado — foi a causa de todo 400 deste import). Copia
      // explícita no lugar.
      const noRows = {}
      for (const k in result) noRows[k] = result[k]
      noRows.success = true
      noRows.message = 'Nada importável.'
      return e.json(200, noRows)
    }

    // Encontra uma variação do produto cujo label/sku bata com a variação do COD_PRODUTO.
    const findVariation = (txApp, productId, variationRaw) => {
      const vNorm = normForCompare(variationRaw)
      if (!vNorm) return null
      try {
        const list = txApp.findRecordsByFilter(
          'product_variations',
          "product = '" + escapeFilter(productId) + "'",
          '',
          50,
          0,
        )
        for (let i = 0; i < list.length; i++) {
          const v = list[i]
          const sku = v.getString('sku') || ''
          let label = ''
          try {
            const attrs = JSON.parse(v.getString('attributes') || '{}')
            const values = Object.keys(attrs)
              .filter((k) => String(attrs[k]).trim() !== '')
              .map((k) => String(attrs[k]).trim())
            label = values.join(' / ')
          } catch (_) {}
          const skuSuffix = sku.replace(
            new RegExp('^' + escapeFilter(productId) + '[\\s\\-_]*'),
            '',
          )
          const candidates = [label, sku, skuSuffix]
          for (let j = 0; j < candidates.length; j++) {
            if (candidates[j] && normForCompare(candidates[j]) === vNorm) return v
          }
        }
      } catch (_) {}
      return null
    }

    // Localiza produto APENAS por código de barras (codigo_barras e
    // codigo_barras_tecson), comparando sem zeros à esquerda. COD_PRODUTO/id
    // Tecson NÃO são usados como chave.
    const findProductsByBarcode = (txApp, barcodeKey) => {
      if (!barcodeKey) return []
      const esc = escapeFilter(barcodeKey)
      // '~' traz candidatos que CONTÊM o valor; a igualdade exata (sem zeros) é
      // conferida em JS abaixo — cobre '442497' e '0000000442497' gravados.
      const filter = "codigo_barras ~ '" + esc + "' || codigo_barras_tecson ~ '" + esc + "'"
      let candidates = []
      try {
        candidates = txApp.findRecordsByFilter('products', filter, '-created', 50, 0)
      } catch (_) {
        candidates = []
      }
      const matches = []
      for (let i = 0; i < candidates.length; i++) {
        const p = candidates[i]
        const bcs = [p.getString('codigo_barras'), p.getString('codigo_barras_tecson')]
        for (let j = 0; j < bcs.length; j++) {
          const parsed = parseBarcode(bcs[j])
          if (parsed.key && parsed.key === barcodeKey) {
            matches.push(p)
            break
          }
        }
      }
      return matches
    }

    try {
      // Resolvedor de produto APENAS-LEITURA (usado pela prévia): nunca salva.
      const resolveRow = (appLike, entry, qty) => {
        const outcome = { status: '', product: null, variation: null }
        const matches = findProductsByBarcode(appLike, entry.barcode_key)
        if (matches.length > 1) {
          outcome.status = 'conflict'
          return outcome
        }
        if (matches.length === 1) {
          outcome.product = matches[0]
          if (entry.variation) {
            const variationRecord = findVariation(appLike, matches[0].id, entry.variation)
            if (variationRecord) {
              outcome.variation = variationRecord
            }
            // v0.0.304: variação derivada do COD_PRODUTO sem correspondente NÃO é
            // mais classificada como 'new_variation' — o sufixo vira apenas texto
            // no campo 'variacao' do produto (igual ao produto novo). Nenhuma
            // variação fantasma quantity=0 é criada.
          }
          outcome.status = qty === 0 ? 'existing_zero' : 'existing'
          return outcome
        }
        outcome.status = qty === 0 ? 'new_zero' : 'new'
        return outcome
      }

      // Prévia (dry_run): valida e classifica cada linha — NENHUM save().
      if (dryRun) {
        const resellerName = (function () {
          try {
            return $app.findRecordById('resellers', resellerId).getString('name')
          } catch (_) {
            return ''
          }
        })()
        for (let k = 0; k < validKeys.length; k++) {
          const entry = perBarcode[validKeys[k]]
          const qty = entry.quantity
          const row = entry.row
          const line = row.line
          const outcome = resolveRow($app, entry, qty)

          if (outcome.status === 'conflict') {
            result.skipped.push({
              line: line,
              code: entry.cod_produto_original,
              barcode: entry.barcode_original,
              reason:
                'Conflito: mais de um produto com o código de barras ' +
                entry.barcode_original +
                '. Resolva manualmente.',
            })
            continue
          }

          if (outcome.status === 'new' || outcome.status === 'new_zero') {
            const classification =
              qty === 0
                ? 'novo — cadastro/mapeamento somente (qty 0)'
                : 'novo — estoque físico 0, quantidade na posse'
            result.skipped.push({
              line: line,
              code: entry.cod_produto_original,
              barcode: entry.barcode_original,
              reason: 'Prévia: ' + classification,
            })
            result.products_created++
            if (entry.variation) result.variations_created++
            continue
          }

          // v0.0.304: o status 'new_variation' não existe mais — a variação
          // derivada do COD_PRODUTO sem correspondente no produto NUNCA é criada
          // (era a fonte das variações fantasma quantity=0). O sufixo vai apenas
          // como texto no campo 'variacao' do produto (v. bloco existente abaixo).
          if (entry.variation && outcome.status === 'existing' && !outcome.variation) {
            result.skipped.push({
              line: line,
              code: entry.cod_produto_original,
              barcode: entry.barcode_original,
              reason:
                'Prévia: sufixo "' +
                entry.variation +
                '" vai só como texto no campo variação do produto — nenhuma variação é criada.',
            })
          }

          // existing / existing_zero
          const product = outcome.product
          if (qty === 0) {
            result.skipped.push({
              line: line,
              code: entry.cod_produto_original,
              barcode: entry.barcode_original,
              reason: 'Prévia: existente — cadastro/mapeamento somente (qty 0).',
            })
            continue
          }
          try {
            const existing = $app.findRecordsByFilter(
              'reseller_stock_items',
              "reseller = '" +
                escapeFilter(resellerId) +
                "' && product = '" +
                escapeFilter(product.id) +
                "'",
              '',
              1,
              0,
            )
            if (existing.length > 0) {
              const cur = existing[0].getInt('quantity') || 0
              // v0.0.401: sem trava "mesmo saldo" — reimportar SEMPRE soma.
              result.skipped.push({
                line: line,
                code: entry.cod_produto_original,
                barcode: entry.barcode_original,
                reason: 'Prévia: posse atual ' + cur + ' → ' + (cur + qty) + ' (aumenta posse)',
              })
              result.stock_items_updated++
              result.products_updated++
              // v0.0.397 (prévia): informa a soma no Estoque Inicial.
              try {
                const curInit = outcome.product.getInt('qtde_inicial') || 0
                result.skipped[result.skipped.length - 1].reason +=
                  ' — Estoque Inicial ' + curInit + ' → ' + (curInit + qty)
              } catch (_) {}
            } else {
              result.skipped.push({
                line: line,
                code: entry.cod_produto_original,
                barcode: entry.barcode_original,
                reason: 'Prévia: posse nova de ' + qty + ' unidade(s)',
              })
              // v0.0.397 (prévia): informa a soma no Estoque Inicial.
              try {
                const curInit = outcome.product.getInt('qtde_inicial') || 0
                result.skipped[result.skipped.length - 1].reason +=
                  ' — Estoque Inicial ' + curInit + ' → ' + (curInit + qty)
              } catch (_) {}
              result.stock_items_created++
              result.products_updated++
            }
          } catch (_) {
            result.stock_items_created++
            result.products_updated++
          }
        }
        result.success = true
        // JSVM: sem spread de objeto ({ ...x } vira __spreadValues, não
        // definido no handler isolado — causa dos 400 das prévias). Cópia
        // explícita no lugar.
        const preview = {}
        for (const k in result) preview[k] = result[k]
        preview.message = 'Prévia validada no servidor — nenhum registro foi gravado.'
        return e.json(200, preview)
      }

      // IMPORTAÇÃO REAL (dry_run=false): transação tudo-ou-nada.
      $app.runInTransaction((txApp) => {
        const reseller = txApp.findRecordById('resellers', resellerId)
        const resellerName = reseller.getString('name')

        // v0.0.401: itens da MALETA a criar no fim da MESMA transação (todas as
        // peças importadas com qty > 0, preço do CSV).
        const maletaItems = []
        let maletaPieces = 0
        let maletaValue = 0

        for (let k = 0; k < validKeys.length; k++) {
          const key = validKeys[k]
          const entry = perBarcode[key]
          const qty = entry.quantity
          const row = entry.row
          const line = row.line

          const matches = findProductsByBarcode(txApp, entry.barcode_key)

          if (matches.length > 1) {
            result.skipped.push({
              line: line,
              code: entry.cod_produto_original,
              barcode: entry.barcode_original,
              reason:
                'Conflito: ' +
                matches.length +
                ' produtos com o código de barras ' +
                entry.barcode_original +
                '. Resolva manualmente.',
            })
            continue
          }

          let product = matches.length === 1 ? matches[0] : null
          let isNew = false
          let isNewVariation = false
          let variationRecord = null
          const importedImage = String(row.imagem || '').trim()

          if (!product) {
            // Produto novo: Físico 0, quantidade só na posse, não publicado.
            // CHAVE = CODIGO_BARRAS original da Tecson (preservado com zeros à
            // esquerda para auditoria). COD_PRODUTO vira complemento/origem.
            isNew = true
            const col = txApp.findCollectionByNameOrId('products')
            product = new Record(col)
            product.set('description', row.description || 'Produto importado Tecson')
            product.set('nome_produto', row.description || 'Produto importado Tecson')
            product.set('variacao', entry.variation || '')
            product.set('codigo_barras', entry.barcode_original)
            product.set('codigo_barras_tecson', entry.barcode_original)
            if (entry.cod_base) product.set('codigo_produto_tecson', entry.cod_base)
            product.set('quantity', 0)
            // v0.0.397: produto novo → Estoque Inicial = quantidade importada
            // (físico segue 0; quantidade fica só na posse da revendedora).
            product.set('qtde_inicial', qty)
            product.set('qtde_loja_virtual', 0)
            product.set('publicar_no_ecommerce', false)
            product.set('estado_ativo_ecommerce', false)
            product.set('status', 'unavailable')
            product.set('criado_em_origem', IMPORT_ORIGIN_TAG)
            product.set('sku_ecommerce', '')
            if (entry.cod_base) {
              product.set('sku_interno', entry.cod_base)
              product.set('sku_novo', entry.cod_base)
            }
            // IMAGEM (v0.0.285): produto novo → baixa a foto da CDN SERVER-SIDE
            // e grava no campo photos (upload PB). image_url mantém a URL como
            // referência de origem/fallback. Falha no download NÃO aborta.
            if (importedImage) {
              product.set('image_url', importedImage)
              try {
                const file = downloadPhotoFile(importedImage, entry.barcode_key || 'novo')
                if (file) product.set('photos', [file])
              } catch (errPhoto) {
                console.log('tecson/import foto (novo): ' + errPhoto.message)
              }
            }
            if (row.description) product.set('nome_original_tecson', row.description)
            if (row.selling_price) product.set('selling_price', parseFloat(row.selling_price) || 0)
            // FORNECEDOR: informativo, vindo do CSV (ex.: 'Scaglioni Joias').
            if (row.fornecedor) product.set('fornecedor', String(row.fornecedor).trim())
            txApp.save(product)
            result.products_created++
            if (importedImage) {
              if (product.get('photos') && product.get('photos').length > 0) {
                result.photos_attached++
              } else {
                result.photos_failed++
              }
            }

            if (entry.variation) {
              const colVar = txApp.findCollectionByNameOrId('product_variations')
              const varRec = new Record(colVar)
              varRec.set('product', product.id)
              varRec.set('sku', entry.cod_produto_original || entry.barcode_original)
              varRec.set('attributes', JSON.stringify({ Variacao: entry.variation }))
              varRec.set('price', parseFloat(row.selling_price) || 0)
              varRec.set('quantity', 0)
              txApp.save(varRec)
              result.variations_created++
            }
          } else {
            // Produto existente: usa a variação REAL do produto quando o sufixo
            // do COD_PRODUTO casar com uma existente. v0.0.304: quando NÃO casar,
            // NADA é criado em product_variations (era a fonte das variações
            // fantasma quantity=0 que bloqueiam o scanner da maleta) — o sufixo
            // vira apenas texto no campo 'variacao' do produto, como já ocorre
            // no produto novo.
            if (entry.variation) {
              variationRecord = findVariation(txApp, product.id, entry.variation)
              if (!variationRecord && !product.getString('variacao')) {
                product.set('variacao', entry.variation)
                product.set(
                  'nome_original_tecson',
                  row.description || product.getString('nome_original_tecson'),
                )
                txApp.save(product)
              }
            }
            // Auditoria: grava o código de barras da Tecson se o produto não tinha.
            if (entry.barcode_original && !product.getString('codigo_barras_tecson')) {
              product.set('codigo_barras_tecson', entry.barcode_original)
              txApp.save(product)
            }
            // IMAGEM (v0.0.285): produto existente SEM foto nenhuma → baixa a
            // foto da CDN SERVER-SIDE e grava no campo photos (upload PB).
            // Regra intocável: quem JÁ TEM foto (photos preenchido ou imagem
            // própria) não é sobrescrito nem duplicado. Preços/quantidades não
            // são alterados por este bloco. Falha no download NÃO aborta.
            if (importedImage && !productHasPhoto(product)) {
              try {
                const file = downloadPhotoFile(importedImage, entry.barcode_key || product.id)
                if (file) {
                  product.set('photos', [file])
                  txApp.save(product) // image_url não é alterado (não era da CDN)
                  result.photos_attached++
                } else {
                  result.photos_failed++
                }
              } catch (errPhoto) {
                console.log('tecson/import foto (existente): ' + errPhoto.message)
              }
            }
            // FORNECEDOR: só preenche se o produto não tinha nenhum.
            if (row.fornecedor && !product.getString('fornecedor')) {
              product.set('fornecedor', String(row.fornecedor).trim())
              txApp.save(product)
            }
          }

          if (qty === 0) {
            result.skipped.push({
              line: line,
              code: entry.cod_produto_original,
              barcode: entry.barcode_original,
              reason: 'Quantidade zero — cadastro/mapeamento somente. Sem posse criada.',
            })
            continue
          }

          // Posse da revendedora: registro único por (reseller, product).
          const existing = txApp.findRecordsByFilter(
            'reseller_stock_items',
            "reseller = '" +
              escapeFilter(resellerId) +
              "' && product = '" +
              escapeFilter(product.id) +
              "'",
            '',
            1,
            0,
          )
          if (existing.length > 0) {
            const rec = existing[0]
            const cur = rec.getInt('quantity') || 0
            // v0.0.401: trava "Já importado (mesmo saldo)" removida — a
            // reimportação SEMPRE soma a quantidade na posse (decisão do usuário).
            // v0.0.412 (decisão do usuário): preço da peça é SEMPRE o do CSV —
            // a posse existente recebe o selling_price do CSV (nunca mantém o
            // preço antigo da posse nem usa o preço do site). A maleta já usa
            // o preço do CSV nos items.
            rec.set('quantity', cur + qty)
            rec.set('selling_price', parseFloat(row.selling_price) || rec.getFloat('selling_price'))
            txApp.save(rec)
            result.stock_items_updated++
            // v0.0.397: Estoque Inicial SOMA a quantidade importada (nunca
            // sobrescreve) — junto da posse, na importação efetiva.
            if (!isNew) {
              const curInit = product.getInt('qtde_inicial') || 0
              product.set('qtde_inicial', curInit + qty)
              txApp.save(product)
              result.products_updated++
            }
          } else {
            const colSi = txApp.findCollectionByNameOrId('reseller_stock_items')
            const rec = new Record(colSi)
            rec.set('reseller', resellerId)
            rec.set('product', product.id)
            rec.set('quantity', qty)
            if (row.selling_price) rec.set('selling_price', parseFloat(row.selling_price) || 0)
            txApp.save(rec)
            result.stock_items_created++
            // v0.0.397: produto existente ganhando posse NOVA também soma o
            // Estoque Inicial (produto novo já gravou qtde_inicial = qty).
            if (!isNew) {
              const curInit = product.getInt('qtde_inicial') || 0
              product.set('qtde_inicial', curInit + qty)
              txApp.save(product)
              result.products_updated++
            }
          }

          // v0.0.401: peça entra na MALETA da importação com o PREÇO DO CSV
          // (nunca o preço do estoque atualizado do produto).
          // v0.0.406: item COMPLETO (mesmo formato da tela Nova Entrega —
          // reseller_stock_operations.js), para o romaneio/Termo imprimir
          // Produto, Código, Variação e subtotal:
          //   code = código de etiqueta (CODIGO_BARRAS); se o produto não tem,
          //   cai para o código interno do produto.
          //   description = nome do produto
          //   variation_sku = TEXTO da variação gravado em 'variacao'
          //     (regra v0.0.304 — texto em 'variacao' NÃO é variação real)
          //   subtotal = selling_price × quantity
          const csvPrice = parseFloat(row.selling_price) || 0
          const maletaBarcode = product.getString('codigo_barras')
          const maletaCode = maletaBarcode ? maletaBarcode : product.getString('code')
          const maletaVariation = product.getString('variacao')
          maletaItems.push({
            product_id: product.id,
            code: maletaCode,
            description: product.getString('description') || product.getString('nome_produto'),
            variation_sku: maletaVariation ? maletaVariation : undefined,
            quantity: qty,
            selling_price: csvPrice,
            subtotal: Math.round(csvPrice * qty * 100) / 100,
          })
          maletaPieces += qty
          maletaValue += csvPrice * qty
        }

        // MALETA EM ABERTO (v0.0.401) — gravada na MESMA transação, no MESMO
        // formato da tela Nova Entrega (rota /reseller-stock/delivery):
        // reseller_deliveries com items (JSON), código da sequência
        // COMPARTILHADA reseller_movement_seq, return_deadline = hoje + 15 dias
        // (date-only, mesma convenção da tela) e BLOCO ÚNICO (seq 1) no
        // blocks_snapshot — a devolução, o quadro financeiro e o Termo impresso
        // funcionam de graça. Nenhum item de qty 0 entra.
        if (maletaPieces > 0) {
          // Mesmo contador compartilhado das entregas/devoluções manuais.
          let deliveryCode = ''
          try {
            let seqRec = null
            try {
              seqRec = txApp.findFirstRecordByFilter(
                'app_sequences',
                "name = 'reseller_movement_seq'",
              )
            } catch (_) {}
            let nextVal = 1
            if (seqRec) {
              nextVal = (seqRec.getInt('current_value') || 0) + 1
              seqRec.set('current_value', nextVal)
              txApp.save(seqRec)
            } else {
              const seqCol = txApp.findCollectionByNameOrId('app_sequences')
              const newSeqRec = new Record(seqCol)
              newSeqRec.set('name', 'reseller_movement_seq')
              newSeqRec.set('current_value', nextVal)
              txApp.save(newSeqRec)
            }
            deliveryCode = String(nextVal)
          } catch (seqErr) {
            console.log('tecson/import seq: ' + seqErr.message)
            deliveryCode = new Date().getTime().toString().slice(-6)
          }

          // Data-only (YYYY-MM-DD) de hoje + 15 dias — MALETA IMPORTADA tem
          // prazo de 15 dias (decisão do usuário v0.0.412). A entrega MANUAL
          // pela tela Nova Entrega continua com 30 dias (reseller_stock_operations.js).
          const dl = new Date(Date.now() + 15 * 24 * 60 * 60 * 1000)
          const returnDeadline =
            dl.getFullYear() +
            '-' +
            ('0' + (dl.getMonth() + 1)).slice(-2) +
            '-' +
            ('0' + dl.getDate()).slice(-2)

          const deliveryCol = txApp.findCollectionByNameOrId('reseller_deliveries')
          const deliveryRec = new Record(deliveryCol)
          deliveryRec.set('code', deliveryCode)
          deliveryRec.set('reseller', resellerId)
          deliveryRec.set('operator', authUser.id)
          deliveryRec.set('items', JSON.stringify(maletaItems))
          deliveryRec.set('total_items_count', maletaPieces)
          deliveryRec.set('total_value', maletaValue)
          deliveryRec.set('notes', 'Maleta importada do Tecson (preço do CSV)')
          deliveryRec.set('return_deadline', returnDeadline)
          deliveryRec.set('status', 'pending_signature')
          // BLOCO ÚNICO: todas as peças do CSV no bloco 1 (piece_ids na ordem
          // do CSV, productId × qty) — mesmo formato do snapshot da tela.
          const pieceIds = []
          for (let m = 0; m < maletaItems.length; m++) {
            for (let q = 0; q < maletaItems[m].quantity; q++) {
              pieceIds.push(maletaItems[m].product_id)
            }
          }
          deliveryRec.set(
            'blocks_snapshot',
            JSON.stringify([{ seq: 1, quantity: maletaPieces, piece_ids: pieceIds }]),
          )
          txApp.save(deliveryRec)

          result.delivery_created = 1
          result.delivery_code = deliveryCode
          result.delivery_pieces = maletaPieces
          result.delivery_value = maletaValue
          result.skipped.push({
            line: 0,
            code: '',
            barcode: '',
            reason:
              'Maleta criada: código ' +
              deliveryCode +
              ' — ' +
              maletaPieces +
              ' peça(s), bloco único, prazo de devolução ' +
              returnDeadline +
              '.',
          })
        }
      })

      result.success = true
      return e.json(200, result)
    } catch (err) {
      console.log('tecson/reseller-import erro:', err.message)
      return e.json(400, { error: err.message || 'Falha na importação.' })
    }
  },
  $apis.requireAuth(),
)

// ─────────────────────────────────────────────────────────────────────────────
// ROTINA DE LIMPEZA (v0.0.280) — remove o lixo criado pelas PRÉVIAS com o bug
// v0.0.278 (gerar prévia gravava de verdade em 2026-11-26 ~20:47→00:24 UTC).
//
// O usuário NUNCA confirmou importação nenhuma nesse dia, então o critério
// passa a ser (MARCADOR OU JANELA DE CRIAÇÃO):
//   1. MARCADOR: produtos com criado_em_origem = IMPORT_ORIGIN_TAG criados na
//      janela — e as posses/variações/links ligados a eles.
//   2. JANELA DE CRIAÇÃO: QUALQUER produto OU posse (reseller_stock_items)
//      criado na janela informada, MESMO sem o marcador — reseller_stock_items
//      nem tem o campo criado_em_origem, e as 79 posses de 26/11 ~21:24 BRT
//      (00:24 UTC de 27/11) sobreviveram à limpeza anterior por isso.
// Dados legítimos de outras datas (ex. importação de 24/11) NÃO são tocados.
//
// dry_run=true conta e classifica sem apagar nada (usado pelo diálogo de
// confirmação da página, que mostra o resumo POR CRITÉRIO antes de apagar).
// Protegido: apenas admin/superadmin.
// ─────────────────────────────────────────────────────────────────────────────
routerAdd(
  'POST',
  '/backend/v1/tecson/reseller-import/cleanup-preview',
  (e) => {
    const authUser = e.auth
    if (!authUser) return e.json(401, { error: 'Não autorizado.' })

    const role = authUser.getString('role')
    if (role !== 'superadmin' && role !== 'admin') {
      return e.json(403, { error: 'Apenas superadmin/admin podem executar a limpeza.' })
    }

    // Mesmo marcador gravado pelo import (declaração duplicada inline — JSVM
    // não compartilha top-level entre handlers).
    const IMPORT_ORIGIN_TAG = 'Migração Tecson — posse de revendedora'

    const body = e.requestInfo().body || {}
    const dayStart = String(body.day_start || '2026-11-26 12:00:00.000Z')
    const dayEnd = String(body.day_end || '2026-11-27 03:00:00.000Z')
    const dryRun = !!body.dry_run

    const response = {
      success: false,
      dry_run: dryRun,
      day_start: dayStart,
      day_end: dayEnd,
      products_deleted: 0,
      products_deleted_by_tag: 0,
      products_deleted_by_window: 0,
      stock_items_deleted: 0,
      stock_items_deleted_by_tag: 0,
      stock_items_deleted_by_window: 0,
      variations_deleted: 0,
      category_links_deleted: 0,
      resellers_affected: [],
    }

    try {
      $app.runInTransaction((txApp) => {
        // Produtos-lixo da janela: com o marcador (critério 1) OU sem ele
        // (critério 2 — mesmo bug da prévia). Tudo criado na janela é lixo,
        // pois nenhuma importação real foi confirmada nesse período.
        const productsByTag = txApp.findRecordsByFilter(
          'products',
          "criado_em_origem = '" +
            IMPORT_ORIGIN_TAG +
            "' && created >= '" +
            dayStart +
            "' && created < '" +
            dayEnd +
            "'",
          '-created',
          1000,
          0,
        )
        const productsByWindow = txApp.findRecordsByFilter(
          'products',
          "created >= '" + dayStart + "' && created < '" + dayEnd + "'",
          '-created',
          1000,
          0,
        )

        // Posses criadas na janela (critério 2). reseller_stock_items não tem
        // criado_em_origem — a janela de criação é o único critério possível.
        const stockByWindow = txApp.findRecordsByFilter(
          'reseller_stock_items',
          "created >= '" + dayStart + "' && created < '" + dayEnd + "'",
          '',
          1000,
          0,
        )

        // Dedup de posses por id: cada apagado é contado no SEU critério
        // (janela tem prioridade; posses de produtos do marcador que tenham
        // outra data de criação caem no critério do marcador).
        const stockToDelete = {}
        for (let i = 0; i < stockByWindow.length; i++) {
          stockToDelete[stockByWindow[i].id] = {
            rec: stockByWindow[i],
            byWindow: true,
          }
        }

        // Produtos alvo: dedup por id (byWindow só quando NÃO veio do marcador).
        const productsToDelete = {}
        for (let i = 0; i < productsByTag.length; i++) {
          productsToDelete[productsByTag[i].id] = { rec: productsByTag[i], byWindow: false }
        }
        for (let i = 0; i < productsByWindow.length; i++) {
          const p = productsByWindow[i]
          if (!productsToDelete[p.id]) {
            productsToDelete[p.id] = { rec: p, byWindow: true }
          }
        }

        // Posses dos produtos alvo criadas FORA da janela (defensivo — hoje não
        // deve haver nenhuma): entram pelo critério do marcador/produto.
        for (const pid in productsToDelete) {
          let posses = []
          try {
            posses = txApp.findRecordsByFilter(
              'reseller_stock_items',
              "product = '" + pid + "'",
              '',
              100,
              0,
            )
          } catch (_) {
            posses = []
          }
          for (let j = 0; j < posses.length; j++) {
            if (!stockToDelete[posses[j].id]) {
              stockToDelete[posses[j].id] = { rec: posses[j], byWindow: false }
            }
          }
        }

        if (dryRun) {
          // Apenas contagem/classificação — NADA é apagado.
          for (const sid in stockToDelete) {
            response.stock_items_deleted++
            if (stockToDelete[sid].byWindow) response.stock_items_deleted_by_window++
            else response.stock_items_deleted_by_tag++
            const rid = stockToDelete[sid].rec.getString('reseller')
            if (response.resellers_affected.indexOf(rid) === -1) {
              response.resellers_affected.push(rid)
            }
          }
          for (const pid in productsToDelete) {
            response.products_deleted++
            if (productsToDelete[pid].byWindow) response.products_deleted_by_window++
            else response.products_deleted_by_tag++
          }
          return
        }

        // Limpeza real: primeiro as posses, depois variações/links/produtos.
        for (const sid in stockToDelete) {
          txApp.delete(stockToDelete[sid].rec)
          response.stock_items_deleted++
          if (stockToDelete[sid].byWindow) response.stock_items_deleted_by_window++
          else response.stock_items_deleted_by_tag++
          const rid = stockToDelete[sid].rec.getString('reseller')
          if (response.resellers_affected.indexOf(rid) === -1) {
            response.resellers_affected.push(rid)
          }
        }

        for (const pid in productsToDelete) {
          // Variações do produto.
          try {
            const vars = txApp.findRecordsByFilter(
              'product_variations',
              "product = '" + pid + "'",
              '',
              100,
              0,
            )
            for (let j = 0; j < vars.length; j++) {
              txApp.delete(vars[j])
              response.variations_deleted++
            }
          } catch (_) {}

          // Links de categoria (relações cascade não configuradas).
          try {
            const links = txApp.findRecordsByFilter(
              'product_category_links',
              "product = '" + pid + "'",
              '',
              50,
              0,
            )
            for (let j = 0; j < links.length; j++) {
              txApp.delete(links[j])
              response.category_links_deleted++
            }
          } catch (_) {}

          txApp.delete(productsToDelete[pid].rec)
          response.products_deleted++
          if (productsToDelete[pid].byWindow) response.products_deleted_by_window++
          else response.products_deleted_by_tag++
        }

        // Saldo é DERIVADO (soma das posses): apagar as linhas já corrige os
        // totais — não há campo de saldo gravado para recomputar.
      })
      response.success = true
      console.log(
        'tecson cleanup-preview:',
        response.products_deleted,
        'produtos,',
        response.stock_items_deleted,
        'posses,',
        dryRun ? 'dry_run (nada apagado)' : 'APAGADO',
      )
      return e.json(200, response)
    } catch (err) {
      console.log('tecson/cleanup-preview erro:', err.message)
      return e.json(400, { error: err.message || 'Falha na limpeza.' })
    }
  },
  $apis.requireAuth(),
)

// ─────────────────────────────────────────────────────────────────────────────
// LIMPEZA PONTUAL (v0.0.400) — desfaz a importação Tecson revendedora feita em
// 21/12/2026 entre 13:00:50 e 13:00:52 BRT (16:00:50 → 16:00:52 UTC) na
// revendedora Adriana_de_Oliveira_Mattos (id j66i0tgsut4x8d9).
//
// O que faz (dentro de UMA transação):
//   1. Apaga as posses de reseller_stock_items criadas na janela dessa
//      revendedora (18 registros, todos quantity 1);
//   2. Devolve qtde_inicial -= quantity em CADA produto dessas posses —
//      a v0.0.397 somou a quantidade importada ao Estoque Inicial; todos os
//      produtos já existiam antes (nenhum produto novo foi criado).
//
// O que NUNCA toca: posses de 28/11 (maleta em trabalho), estoque físico
// (products.quantity), movimentações, vendas, outras revendedoras. Linhas
// 17–18 (622134 VERDE, 501781 PRATA) foram bloqueadas pela trava "mesmo
// saldo" — nada a reverter nelas (e a janela não as alcança).
//
// dry_run=true conta e classifica sem apagar nada. Protegido: superadmin/admin.
// ─────────────────────────────────────────────────────────────────────────────
routerAdd(
  'POST',
  '/backend/v1/tecson/reseller-import/cleanup-adriana-20261221',
  (e) => {
    const authUser = e.auth
    if (!authUser) return e.json(401, { error: 'Não autorizado.' })

    const role = authUser.getString('role')
    if (role !== 'superadmin' && role !== 'admin') {
      return e.json(403, { error: 'Apenas superadmin/admin podem executar a limpeza.' })
    }

    const RESELLER_ID = 'j66i0tgsut4x8d9'
    const WIN_START = '2026-12-21 16:00:50.000Z'
    const WIN_END = '2026-12-21 16:00:52.000Z'

    const body = e.requestInfo().body || {}
    const dryRun = !!body.dry_run

    const response = {
      success: false,
      dry_run: dryRun,
      reseller_id: RESELLER_ID,
      window_start: WIN_START,
      window_end: WIN_END,
      stock_items_deleted: 0,
      products_reverted: 0,
      details: [],
    }

    try {
      $app.runInTransaction((txApp) => {
        const posses = txApp.findRecordsByFilter(
          'reseller_stock_items',
          "reseller = '" +
            RESELLER_ID +
            "' && created >= '" +
            WIN_START +
            "' && created < '" +
            WIN_END +
            "'",
          'created',
          200,
          0,
        )

        for (let i = 0; i < posses.length; i++) {
          const rec = posses[i]
          const productId = rec.getString('product')
          const qty = rec.getInt('quantity') || 1
          let newInit = null
          let productFound = false

          // Devolve o Estoque Inicial (v0.0.397 somou qty na importação).
          try {
            const product = txApp.findRecordById('products', productId)
            productFound = true
            const curInit = product.getInt('qtde_inicial') || 0
            newInit = Math.max(0, curInit - qty)
            if (newInit !== curInit) {
              product.set('qtde_inicial', newInit)
              txApp.save(product)
              response.products_reverted++
            }
          } catch (_) {
            productFound = false
          }

          if (!dryRun) {
            txApp.delete(rec)
          }

          response.stock_items_deleted++
          response.details.push({
            stock_item_id: rec.id,
            product_id: productId,
            quantity: qty,
            qtde_inicial: newInit,
            product_found: productFound,
          })
        }
      })

      response.success = true
      console.log(
        'tecson cleanup-adriana-20261221:',
        response.stock_items_deleted,
        'posses,',
        response.products_reverted,
        'produtos revertidos,',
        dryRun ? 'dry_run (nada apagado)' : 'APAGADO',
      )
      return e.json(200, response)
    } catch (err) {
      console.log('tecson/cleanup-adriana erro:', err.message)
      return e.json(400, { error: err.message || 'Falha na limpeza.' })
    }
  },
  $apis.requireAuth(),
)

// ─────────────────────────────────────────────────────────────────────────────
// REPARO DA MALETA IMPORTADA (v0.0.406) — as maletas criadas pela importação
// Tecson de revendedora (v0.0.401, nota "Maleta importada do Tecson") gravaram
// os itens só com {product_id, quantity, selling_price}, e o romaneio/Termo
// imprime "—" nas colunas Produto/Código/Variação/subtotal.
//
// Esta rotina REESCREVE os items de cada entrega afetada, completando por
// product_id:
//   code         = codigo_barras do produto (fallback: código interno)
//   description  = nome do produto (nome_produto || description)
//   variation_sku= texto do campo 'variacao' (regra v0.0.304 — NÃO é variação
//                  real de product_variations)
//   subtotal     = selling_price × quantity (arredondado a 2 casas)
//
// NUNCA altera: quantity, selling_price, total_items_count, total_value,
// blocks_snapshot, posse (reseller_stock_items) nem estoque físico. Itens que
// JÁ têm code/description válidos são mantidos como estão (idempotente).
// dry_run=true apenas LISTA as entregas afetadas, sem gravar nada.
// Protegido: apenas superadmin/admin (mesmo padrão das limpezas existentes).
// ─────────────────────────────────────────────────────────────────────────────
routerAdd(
  'POST',
  '/backend/v1/tecson/reseller-import/repair-maleta-items',
  (e) => {
    const authUser = e.auth
    if (!authUser) return e.json(401, { error: 'Não autorizado.' })

    const role = authUser.getString('role')
    if (role !== 'superadmin' && role !== 'admin') {
      return e.json(403, { error: 'Apenas superadmin/admin podem executar o reparo.' })
    }

    const DELIVERY_NOTE_TAG = 'Maleta importada do Tecson'
    const body = e.requestInfo().body || {}
    const dryRun = !!body.dry_run

    const response = {
      success: false,
      dry_run: dryRun,
      deliveries_found: 0,
      deliveries_repaired: 0,
      items_repaired: 0,
      details: [],
    }

    try {
      $app.runInTransaction((txApp) => {
        const deliveries = txApp.findRecordsByFilter(
          'reseller_deliveries',
          "notes ~ '" + DELIVERY_NOTE_TAG + "'",
          '-created',
          500,
          0,
        )
        response.deliveries_found = deliveries.length

        for (let d = 0; d < deliveries.length; d++) {
          const rec = deliveries[d]
          let items = []
          try {
            items = JSON.parse(rec.getString('items') || '[]')
          } catch (_) {
            items = []
          }
          if (!Array.isArray(items) || items.length === 0) continue

          let changed = false
          const newItems = []
          const itemDetails = []
          for (let i = 0; i < items.length; i++) {
            const it = items[i]
            const qty = parseFloat(it.quantity) || 0
            const price = parseFloat(it.selling_price) || 0

            // Já completo? mantém como está (idempotente).
            const hasCode = it.code !== undefined && it.code !== null && String(it.code) !== ''
            const hasDesc =
              it.description !== undefined &&
              it.description !== null &&
              String(it.description) !== ''
            const complete = hasCode && hasDesc && it.subtotal !== undefined && it.subtotal !== null
            if (complete) {
              newItems.push(it)
              itemDetails.push({
                product_id: it.product_id,
                repaired: false,
                reason: 'já completo',
              })
              continue
            }

            // Busca o produto pelo product_id do item.
            let product = null
            try {
              product = txApp.findRecordById('products', String(it.product_id || ''))
            } catch (_) {
              product = null
            }

            if (!product) {
              // Produto não existe mais — mantém o item como está.
              newItems.push(it)
              itemDetails.push({
                product_id: it.product_id,
                repaired: false,
                reason: 'produto não encontrado',
              })
              continue
            }

            const barcode = product.getString('codigo_barras')
            const newCode = barcode ? barcode : product.getString('code')
            const newDesc =
              product.getString('nome_produto') || product.getString('description') || ''
            const newVar = product.getString('variacao') || ''
            const newSubtotal = Math.round(price * qty * 100) / 100

            newItems.push({
              product_id: it.product_id,
              code: newCode,
              description: newDesc,
              variation_sku: newVar ? newVar : undefined,
              quantity: qty,
              selling_price: price,
              subtotal: newSubtotal,
            })
            changed = true
            response.items_repaired++
            itemDetails.push({
              product_id: it.product_id,
              repaired: true,
              code: newCode,
              description: newDesc,
              variation_sku: newVar || null,
              subtotal: newSubtotal,
            })
          }

          if (changed && !dryRun) {
            rec.set('items', JSON.stringify(newItems))
            txApp.save(rec)
            response.deliveries_repaired++
          }

          response.details.push({
            delivery_id: rec.id,
            code: rec.getString('code'),
            reseller: rec.getString('reseller'),
            items_total: items.length,
            items_repaired: itemDetails.filter(function (x) {
              return x.repaired
            }).length,
            items: itemDetails,
          })
        }
      })

      response.success = true
      console.log(
        'tecson repair-maleta-items:',
        response.deliveries_found,
        'entregas,',
        response.deliveries_repaired,
        'reparadas,',
        response.items_repaired,
        'itens,',
        dryRun ? 'dry_run (nada gravado)' : 'GRAVADO',
      )
      return e.json(200, response)
    } catch (err) {
      console.log('tecson/repair-maleta-items erro:', err.message)
      return e.json(400, { error: err.message || 'Falha no reparo das maletas.' })
    }
  },
  $apis.requireAuth(),
)

// ─────────────────────────────────────────────────────────────────────────────
// REPARO PONTUAL v0.0.412 — prazo de 15 dias + preço do CSV na posse.
//
// (a) As 4 maletas importadas em 23/12/2025 (códigos 21–24) saíram com
//     return_deadline = created + 30 dias (22/01/2027); a regra nova é 15 dias
//     para maleta IMPORTADA. Corrige para created + 15 dias (07/01/2027).
//     Critérios: notes ~ "Maleta importada do Tecson" E created dentro de
//     2026-12-23 00:00:00.000Z – 2026-12-24 00:00:00.000Z. Maletas de outros
//     dias e entregas MANUAIS não são tocadas. Pula quem já está em 07/01/2027
//     (idempotente).
// (b) Posse p3nskq51tp9f1pz (revendedora j66i0tgsut4x8d9, produto 622134 CONJ
//     CORAÇÃO/PEDRA, qty 2): selling_price 220 → 199 (preço do CSV, decisão
//     v0.0.412). A posse 7a6ja4t8rzprrvw (501781, R$ 210) NÃO é tocada. Pula se
//     já estiver em 199 (idempotente).
//
// dry_run=true (padrão) apenas LISTA, sem gravar. Nada além destes alvos é
// alterado. Esperado no dry-run: exatamente 4 maletas e 1 posse.
// Protegido: apenas superadmin/admin.
// ─────────────────────────────────────────────────────────────────────────────
routerAdd(
  'POST',
  '/backend/v1/tecson/reseller-import/repair-412-deadline-price',
  (e) => {
    const authUser = e.auth
    if (!authUser) return e.json(401, { error: 'Não autorizado.' })

    const role = authUser.getString('role')
    if (role !== 'superadmin' && role !== 'admin') {
      return e.json(403, { error: 'Apenas superadmin/admin podem executar o reparo.' })
    }

    const body = e.requestInfo().body || {}
    const dryRun = body.dry_run !== false

    const DAY_MS = 24 * 60 * 60 * 1000
    // Janela 1-dia: criada em 23/12/2025 (UTC) — nada de outros dias entra.
    const DAY_START = '2026-12-23 00:00:00.000Z'
    const DAY_END = '2026-12-24 00:00:00.000Z'
    const TARGET_DEADLINE = '2027-01-07'
    const POSSESSION_ID = 'p3nskq51tp9f1pz'
    const POSSESSION_PRICE = 199

    const response = {
      success: false,
      dry_run: dryRun,
      deliveries_found: 0,
      deliveries_fixed: 0,
      possessions_found: 0,
      possessions_fixed: 0,
      deliveries: [],
      possessions: [],
      error: '',
    }

    try {
      $app.runInTransaction((txApp) => {
        // (a) maletas importadas criadas em 23/12 apenas.
        const deliveries = txApp.findRecordsByFilter(
          'reseller_deliveries',
          "notes ~ 'Maleta importada do Tecson' && created >= '" +
            DAY_START +
            "' && created < '" +
            DAY_END +
            "'",
          'code',
          500,
          0,
        )
        response.deliveries_found = deliveries.length

        for (let d = 0; d < deliveries.length; d++) {
          const rec = deliveries[d]
          const curDeadline = rec.getString('return_deadline') || ''
          const created = rec.getString('created') || ''
          // Prazo alvo: data de criação (date-only, UTC) + 15 dias.
          let newDeadline = TARGET_DEADLINE
          try {
            const ts = Date.parse(created)
            if (!isNaN(ts)) {
              const nd = new Date(ts + 15 * DAY_MS)
              newDeadline =
                nd.getFullYear() +
                '-' +
                ('0' + (nd.getMonth() + 1)).slice(-2) +
                '-' +
                ('0' + nd.getDate()).slice(-2)
            }
          } catch (_) {}

          const alreadyOk = curDeadline.slice(0, 10) === newDeadline
          response.deliveries.push({
            delivery_id: rec.id,
            code: rec.getString('code'),
            reseller: rec.getString('reseller'),
            created: created,
            current_deadline: curDeadline.slice(0, 10),
            new_deadline: newDeadline,
            fixed: false,
            reason: alreadyOk ? 'prazo já correto' : 'prazo ajustado',
          })

          if (!alreadyOk && !dryRun) {
            rec.set('return_deadline', newDeadline)
            txApp.save(rec)
            response.deliveries_fixed++
            response.deliveries[response.deliveries.length - 1].fixed = true
          }
        }

        // (b) a única posse alvo, por id.
        let pos = null
        try {
          pos = txApp.findRecordById('reseller_stock_items', POSSESSION_ID)
        } catch (_) {
          pos = null
        }
        if (pos) {
          response.possessions_found = 1
          const curPrice = pos.getFloat('selling_price') || 0
          const resellerId = pos.getString('reseller')
          let productCode = ''
          try {
            const prod = txApp.findRecordById('products', pos.getString('product'))
            productCode = prod.getString('code') || ''
          } catch (_) {}
          const alreadyOk = curPrice === POSSESSION_PRICE
          response.possessions.push({
            possession_id: pos.id,
            reseller: resellerId,
            product_code: productCode,
            current_price: curPrice,
            new_price: POSSESSION_PRICE,
            fixed: false,
            reason: alreadyOk ? 'preço já correto' : 'preço ajustado (CSV)',
          })
          if (!alreadyOk && !dryRun) {
            pos.set('selling_price', POSSESSION_PRICE)
            txApp.save(pos)
            response.possessions_fixed++
            response.possessions[response.possessions.length - 1].fixed = true
          }
        }
      })

      response.success = true
      console.log(
        'tecson repair-412:',
        response.deliveries_found,
        'maletas (23/12),',
        response.deliveries_fixed,
        'prazos corrigidos,',
        response.possessions_found,
        'posse(s),',
        response.possessions_fixed,
        'preço(s) corrigido(s),',
        dryRun ? 'dry_run (nada gravado)' : 'GRAVADO',
      )
      return e.json(200, response)
    } catch (err) {
      console.log('tecson/repair-412 erro:', err.message)
      return e.json(400, { error: err.message || 'Falha no reparo de prazo/preço.' })
    }
  },
  $apis.requireAuth(),
)
