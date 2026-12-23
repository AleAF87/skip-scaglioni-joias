/**
 * Exportação de backup em LOTES (CSV + fotos por lote) — apenas superadmin.
 * Substitui a exportação de arquivo único (products_backup_export_v2.js), que
 * estourava o timeout da conexão (~230s) com ~1.400 produtos.
 *
 * Rota: POST /backend/v1/products/export/backup-batch
 * Body (JSON): { page: 1, perPage: 100 }
 *   - page a partir de 1; perPage ~100 (teto 200).
 *
 * Resposta (JSON):
 * {
 *   page, perPage, totalProducts, totalPages,
 *   photos_total, photos_ok, photos_failed,
 *   photos_failed_list: [{ product, file, reason }],
 *   rows: [{ <colunas do CSV atuais, camelCase> }],   → CSV montado no frontend
 *   photos: [{ product_id, index, filename, mime, data_base64 }],  → fotos do lote
 *   consignment_csv_base64: "..."  (só no ÚLTIMO lote — maletas + posses)
 * }
 *
 * O frontend monta o ZIP de cada lote (JSZip) e dispara o download por lote.
 *
 * Restrições JSVM (Skip Cloud): sem require, sem object spread, sem specifier
 * de módulo Node (nem em comentários); TODA a lógica inline no callback (a JSVM
 * executa callbacks em pool separado — funções top-level não são visíveis).
 */

routerAdd(
  'POST',
  '/backend/v1/products/export/backup-batch',
  (e) => {
    const auth = e.auth
    if (!auth || auth.get('role') !== 'superadmin') {
      return e.json(403, { error: 'Apenas o Superadmin pode exportar o backup completo.' })
    }

    // ── base64 em JS puro (atob/btoa não existem na JSVM) ──────────────────
    const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    const base64Encode = function (bytes) {
      let out = ''
      const len = bytes.length
      for (let i = 0; i < len; i += 3) {
        const b1 = bytes[i]
        const b2 = i + 1 < len ? bytes[i + 1] : 0
        const b3 = i + 2 < len ? bytes[i + 2] : 0
        out += B64_CHARS.charAt(b1 >> 2)
        out += B64_CHARS.charAt(((b1 & 3) << 4) | (b2 >> 4))
        out += i + 1 < len ? B64_CHARS.charAt(((b2 & 15) << 2) | (b3 >> 6)) : '='
        out += i + 2 < len ? B64_CHARS.charAt(b3 & 63) : '='
      }
      return out
    }
    // bytes de um reader do filesystem (usado pelo hook antigo em produção)
    const toBytes = function (reader) {
      const out = []
      const b = reader.readAll()
      for (let i = 0; i < b.length; i++) out.push(b[i] & 0xff)
      return out
    }

    // ── 1. Parâmetros do lote ──────────────────────────────────────────────
    let page = 1
    let perPage = 100
    try {
      const body = e.requestInfo().body || {}
      const p = parseInt(body.page, 10)
      const pp = parseInt(body.perPage, 10)
      if (!isNaN(p) && p > 0) page = p
      if (!isNaN(pp) && pp > 0) perPage = pp
    } catch (_) {}
    if (perPage > 200) perPage = 200

    const summary = {
      page: page,
      perPage: perPage,
      totalProducts: 0,
      totalPages: 0,
      photos_total: 0,
      photos_ok: 0,
      photos_failed: 0,
      photos_failed_list: [],
      rows: [],
      photos: [],
      consignment_csv_base64: null,
    }

    // ── 2. Busca paginada dos produtos (ordenada por created, estável) ─────
    let records = []
    try {
      records = $app.findRecordsByFilter('products', '', '-created', perPage, (page - 1) * perPage)
    } catch (err) {
      return e.json(500, { error: 'Falha ao buscar produtos: ' + err })
    }

    let totalProducts = 0
    try {
      totalProducts = $app.countRecords('products', '') || 0
    } catch (_) {
      totalProducts = 0
    }
    summary.totalProducts = totalProducts
    summary.totalPages = Math.max(1, Math.ceil(totalProducts / perPage))

    if (records.length === 0) {
      // Lote vazio (page além do fim): devolve vazio para o frontend encerrar.
      return e.json(200, summary)
    }

    // ── 3. Cache de categorias (mesmos nomes do CSV antigo) ────────────────
    const catNameById = {}
    const typeNameById = {}
    const sizeNameById = {}
    const brandNameById = {}
    const matNameById = {}
    const cacheNames = function (collection, out) {
      try {
        const recs = $app.findRecordsByFilter(collection, '', '-created', 500, 0)
        for (let i = 0; i < recs.length; i++) {
          out[recs[i].get('id')] = recs[i].get('name') || ''
        }
      } catch (_) {}
    }
    cacheNames('product_categories', catNameById)
    cacheNames('product_types', typeNameById)
    cacheNames('product_sizes', sizeNameById)
    cacheNames('brands', brandNameById)
    cacheNames('product_materials', matNameById)

    // ── 4. Linhas do CSV + coleta das fotos do lote ────────────────────────
    const photoJobs = []
    for (let i = 0; i < records.length; i++) {
      const r = records[i]
      const id = r.get('id') || ''
      const typeId = r.get('type') || ''
      const matId = r.get('material') || ''
      const sizeId = r.get('size') || ''
      const catId = r.get('category') || ''
      const brandId = r.get('brand') || ''
      const photos = r.get('photos') || []
      const imageUrl = r.get('image_url') || ''
      const qtde = parseInt(r.get('quantity'), 10) || 0
      const qtdeIni = parseInt(r.get('qtde_inicial'), 10) || 0
      const qtdeLoja = parseInt(r.get('qtde_loja_virtual'), 10) || 0

      summary.rows.push({
        id: id,
        code: r.get('code') || '',
        sku_novo: r.get('sku_novo') || '',
        description: r.get('description') || '',
        nome_produto: r.get('nome_produto') || '',
        variacao: r.get('variacao') || '',
        type: typeNameById[typeId] || '',
        material: matNameById[matId] || '',
        size: sizeNameById[sizeId] || '',
        category: catNameById[catId] || '',
        brand: brandNameById[brandId] || '',
        quantity: qtde,
        qtde_inicial: qtdeIni,
        qtde_loja_virtual: qtdeLoja,
        cost_price: r.get('cost_price') || 0,
        selling_price: r.get('selling_price') || 0,
        location: r.get('location') || '',
        barcode: r.get('codigo_barras') || '',
        barcode_tecson: r.get('codigo_barras_tecson') || '',
        cod_produto_tecson: r.get('codigo_produto_tecson') || '',
        id_tecson: r.get('id_tecson') || '',
        observacoes: r.get('observacoes') || '',
        image_url: imageUrl,
        photo_files: photos.join(', '),
        created: r.get('created') || '',
        updated: r.get('updated') || '',
      })

      // Foto principal: photos[0] (filesystem interno) — fallback image_url.
      if (photos.length > 0 && photos[0]) {
        photoJobs.push({ record: r, file: photos[0], index: 0, productId: id })
      } else if (imageUrl) {
        photoJobs.push({ record: r, file: imageUrl, index: -1, productId: id })
      }
    }

    // ── 5. Baixa as fotos do lote (server-side, sem CORS) ──────────────────
    for (let j = 0; j < photoJobs.length; j++) {
      const job = photoJobs[j]
      summary.photos_total++
      try {
        let bytes = null
        let mime = 'image/jpeg'
        if (job.index >= 0) {
          // Foto do filesystem interno do PocketBase — mesmo padrão do hook
          // antigo (newFilesystem + getReader + toBytes).
          const fsys = $app.newFilesystem()
          let reader = null
          try {
            const fileKey = job.record.baseFilesPath() + '/' + job.file
            reader = fsys.getReader(fileKey)
            const raw = toBytes(reader)
            if (!raw || raw.length === 0) {
              throw new Error('arquivo interno vazio')
            }
            bytes = raw
          } finally {
            try {
              if (reader) reader.close()
            } catch (_) {}
            try {
              fsys.close()
            } catch (_) {}
          }
          const lower = String(job.file).toLowerCase()
          if (lower.indexOf('.png') >= 0) mime = 'image/png'
          else if (lower.indexOf('.webp') >= 0) mime = 'image/webp'
          else if (lower.indexOf('.gif') >= 0) mime = 'image/gif'
        } else {
          // URL externa (CDN Tecson) — server-side, sem CORS.
          let url = String(job.file || '').trim()
          if (url && !/^https?:\/\//i.test(url)) {
            let baseUrl = ''
            try {
              baseUrl = $app.settings().meta.appUrl || ''
            } catch (_) {}
            url = url.charAt(0) === '/' ? baseUrl + url : baseUrl + '/' + url
          }
          const res = $http.send({
            url: url,
            method: 'GET',
            timeout: 15,
          })
          if (res.statusCode >= 400) {
            throw new Error('HTTP ' + res.statusCode + ' ao baixar ' + url)
          }
          bytes = res.body
          const ct = (res.headers && res.headers['content-type']) || ''
          if (ct.indexOf('png') >= 0) mime = 'image/png'
          else if (ct.indexOf('webp') >= 0) mime = 'image/webp'
        }
        if (!bytes || bytes.length === 0) {
          throw new Error('arquivo vazio')
        }
        summary.photos_ok++
        summary.photos.push({
          product_id: job.productId,
          index: job.index,
          filename: job.index >= 0 ? job.file : 'externa_' + job.productId + '.jpg',
          mime: mime,
          data_base64: base64Encode(bytes),
        })
      } catch (err) {
        summary.photos_failed++
        summary.photos_failed_list.push({
          product: job.productId,
          file: job.file,
          reason: String(err).slice(0, 200),
        })
      }
    }

    // ── 6. Último lote: CSV de consignação (maletas + posses) — INLINE ─────
    const isLastPage = page >= summary.totalPages
    if (isLastPage) {
      const consRows = []
      const consFmt = function (n) {
        const num = Number(n) || 0
        return num.toFixed(2).replace('.', ',')
      }
      const consEsc = function (v) {
        if (v === null || v === undefined) return ''
        const s = String(v)
        if (s.indexOf(';') >= 0 || s.indexOf('"') >= 0 || s.indexOf('\n') >= 0) {
          return '"' + s.replace(/"/g, '""') + '"'
        }
        return s
      }
      // Nome da revendedora por id
      const resellerName = {}
      try {
        const rr = $app.findRecordsByFilter('resellers', '', '-created', 500, 0)
        for (let i = 0; i < rr.length; i++) {
          resellerName[rr[i].get('id')] = rr[i].get('name') || rr[i].get('email') || rr[i].get('id')
        }
      } catch (_) {}

      // ── Maletas / entregas ───────────────────────────────────────────────
      consRows.push(
        [
          'Tipo',
          'Revendedora',
          'Codigo Movimento',
          'Status',
          'Data Entrega',
          'Prazo Devolucao',
          'Produto Codigo',
          'Produto Descricao',
          'Variacao',
          'Quantidade',
          'Preco na Maleta',
          'Bloco',
          'Posicao no Bloco',
        ].join(';'),
      )
      try {
        const deliveries = $app.findRecordsByFilter('reseller_deliveries', '', '-created', 500, 0)
        for (let d = 0; d < deliveries.length; d++) {
          const del = deliveries[d]
          const rname = resellerName[del.get('reseller')] || del.get('reseller') || ''
          const code = del.get('delivery_code') || del.get('code') || ''
          const status = del.get('status') || ''
          const dDate = del.get('delivery_date') || del.get('created') || ''
          const rDate = del.get('return_deadline') || ''
          const items = del.get('items')
          let parsed = items
          if (typeof items === 'string') {
            try {
              parsed = JSON.parse(items)
            } catch (_) {
              parsed = []
            }
          }
          if (!parsed || !parsed.length) {
            consRows.push(
              [
                'MALETA',
                consEsc(rname),
                consEsc(code),
                consEsc(status),
                consEsc(dDate),
                consEsc(rDate),
                '',
                '(maleta sem itens)',
                '',
                0,
                '',
                '',
                '',
              ].join(';'),
            )
            continue
          }
          for (let it = 0; it < parsed.length; it++) {
            const item = parsed[it]
            const price =
              item.selling_price !== undefined && item.selling_price !== null
                ? consFmt(item.selling_price)
                : item.price !== undefined && item.price !== null
                  ? consFmt(item.price)
                  : ''
            consRows.push(
              [
                'MALETA',
                consEsc(rname),
                consEsc(code),
                consEsc(status),
                consEsc(dDate),
                consEsc(rDate),
                consEsc(item.code || item.product_code || ''),
                consEsc(item.description || item.nome_produto || item.name || ''),
                consEsc(item.variacao || ''),
                item.quantity || item.qty || 0,
                price,
                item.block_seq !== undefined && item.block_seq !== null ? item.block_seq : '',
                item.added_seq !== undefined && item.added_seq !== null ? item.added_seq : '',
              ].join(';'),
            )
          }
        }
      } catch (err) {
        consRows.push(
          [
            'MALETA',
            '',
            '',
            'ERRO',
            '',
            '',
            '',
            consEsc(String(err).slice(0, 120)),
            '',
            0,
            '',
            '',
            '',
          ].join(';'),
        )
      }

      // ── Posses (reseller_stock_items) ────────────────────────────────────
      consRows.push(Array(13).fill('').join(';'))
      consRows.push(
        [
          'Tipo',
          'Revendedora',
          'Produto Codigo',
          'Produto Descricao',
          'Variacao',
          'Quantidade em Posse',
          'Preco de Venda',
          'Atualizado em',
        ].join(';'),
      )
      try {
        const poss = $app.findRecordsByFilter('reseller_stock_items', '', '-created', 500, 0)
        for (let p = 0; p < poss.length; p++) {
          const rec = poss[p]
          let prodDesc = ''
          let prodCode = ''
          let prodVar = ''
          try {
            const prod = $app.findRecordById('products', rec.get('product'))
            prodCode = prod.get('code') || prod.get('sku_novo') || ''
            prodDesc = prod.get('description') || prod.get('nome_produto') || ''
            prodVar = prod.get('variacao') || ''
          } catch (_) {}
          consRows.push(
            [
              'POSSE',
              consEsc(resellerName[rec.get('reseller')] || rec.get('reseller') || ''),
              consEsc(prodCode),
              consEsc(prodDesc),
              consEsc(prodVar),
              parseInt(rec.get('quantity'), 10) || 0,
              consFmt(rec.get('selling_price')),
              consEsc(rec.get('updated') || ''),
            ].join(';'),
          )
        }
      } catch (err) {
        consRows.push(
          ['POSSE', '', '', 'ERRO: ' + consEsc(String(err).slice(0, 120)), '', 0, '', ''].join(';'),
        )
      }

      const csvText = '﻿' + consRows.join('\r\n') + '\r\n'
      summary.consignment_csv_base64 = base64Encode(csvText)
    }

    console.log(
      'export/backup-batch: page=' +
        page +
        '/' +
        summary.totalPages +
        ' produtos=' +
        records.length +
        ' fotos ok=' +
        summary.photos_ok +
        ' falhas=' +
        summary.photos_failed,
    )
    return e.json(200, summary)
  },
  $apis.requireAuth(),
)
