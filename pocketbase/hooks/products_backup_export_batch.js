/**
 * products_backup_export_batch.js — exportação de backup em LOTES (v0.0.402).
 * Substitui a exportação de arquivo único (products_backup_export_v2.js), que
 * em produção estourava o timeout da conexão (~230s com ~1.400 produtos).
 *
 * Endpoint: POST /backend/v1/products/export/backup-batch
 * Auth: superadmin-only (mesma regra do export antigo, products_export_permission).
 * Body: { page: number, perPage: number }  (perPage 1..100)
 *
 * Resposta JSON:
 *  - rows: produtos do lote (colunas do CSV antigo, 26 colunas essenciais)
 *  - photos: fotos do lote em base64 (falhas individualizadas, não abortam)
 *  - consignment_csv_base64: APENAS no ÚLTIMO lote — CSV de consignação
 *    (maletas/entregas com blocos e preços gravados + posses por revendedora)
 *
 * O ZIP é montado no NAVEGADOR (jszip), não aqui.
 *
 * Restrições da JSVM (Skip Cloud) respeitadas: SEM require(), SEM spread (…),
 * SEM atob/btoa/TextEncoder — base64 e UTF-8 em JS puro inline, como no
 * export v2. Nenhum specifier de módulo aparece aqui, nem em comentários
 * (o scanner do deploy captura textos entre aspas e tenta empacotá-los).
 *
 * v0.0.405 (correção do 400 em produção): o handler chamava photoNameFor2
 * (typo — a função se chama photoNameFor), usava e.request.info.body em vez
 * de e.requestInfo().body e NÃO DEFINIA base64Encode/utf8Bytes (eram locais
 * do handler do export v2) — todos ReferenceError/TypeError na JSVM, que o
 * PocketBase devolve como 400 "Something went wrong while processing your
 * request.". Helpers agora definidos inline neste arquivo.
 */

routerAdd(
  'POST',
  '/backend/v1/products/export/backup-batch',
  (e) => {
    // ── 0. Permissão superadmin server-side ─────────────────────────────────
    let isSuper = false
    try {
      const auth = e.auth
      if (auth && auth.collection().name === 'users' && auth.getString('role') === 'superadmin') {
        isSuper = true
      }
    } catch (_) {
      isSuper = false
    }
    if (!isSuper) {
      return e.json(403, { error: 'Apenas o Superadmin pode exportar o backup completo.' })
    }

    // ── 1. Body: { page, perPage } ──────────────────────────────────────────
    let page = 1
    let perPage = 100
    try {
      const body = (e.requestInfo() || {}).body || {}
      if (body.page !== undefined && body.page !== null) page = parseInt(body.page, 10) || 1
      if (body.perPage !== undefined && body.perPage !== null) {
        perPage = parseInt(body.perPage, 10) || 100
      }
    } catch (_) {}
    if (page < 1) page = 1
    if (perPage < 1 || perPage > 100) perPage = 100

    // ── 1.1 Helpers inline (JSVM não tem atob/btoa/TextEncoder e handlers
    // são isolados — nada de top-level externo é visível aqui) ───────────────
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
    const utf8Bytes = function (str) {
      const out = []
      for (let i = 0; i < str.length; i++) {
        let code = str.charCodeAt(i)
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
          const lo = str.charCodeAt(i + 1)
          if (lo >= 0xdc00 && lo <= 0xdfff) {
            code = 0x10000 + ((code - 0xd800) << 10) + (lo - 0xdc00)
            i++
          }
        }
        if (code < 0x80) {
          out.push(code)
        } else if (code < 0x800) {
          out.push(0xc0 | (code >> 6), 0x80 | (code & 63))
        } else if (code < 0x10000) {
          out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
        } else {
          out.push(
            0xf0 | (code >> 18),
            0x80 | ((code >> 12) & 63),
            0x80 | ((code >> 6) & 63),
            0x80 | (code & 63),
          )
        }
      }
      return out
    }

    // ── 2. Totais (mesmo filtro do export antigo) ───────────────────────────
    let totalProducts = 0
    try {
      totalProducts = $app.countRecords('products', 'id != ""')
    } catch (_) {
      try {
        const c = $app.findRecordsByFilter('products', '', 'created', 1, 0)
        if (c && c.length) {
          totalProducts = 0
        }
      } catch (_2) {}
    }

    const totalPages = Math.max(1, Math.ceil(totalProducts / perPage))

    // ── 3. Produtos do lote (created ASC p/ lotes estáveis) ─────────────────
    const records = $app.findRecordsByFilter(
      'products',
      'id != ""',
      'created',
      perPage,
      (page - 1) * perPage,
    )

    const result = {
      page: page,
      perPage: perPage,
      totalProducts: totalProducts,
      totalPages: totalPages,
      photos_total: 0,
      photos_ok: 0,
      photos_failed: 0,
      photos_failed_list: [],
      rows: [],
      photos: [],
      consignment_csv_base64: null,
    }

    // ── 4. Nomes das relações (type/material/size/marca), sem expand ────────
    const relNames = {}
    const loadRelNames = function (collection) {
      const map = {}
      try {
        const list = $app.findRecordsByFilter(collection, '', '', 10000, 0)
        for (let i = 0; i < list.length; i++) map[list[i].id] = list[i].getString('name') || ''
      } catch (_) {}
      relNames[collection] = map
    }
    loadRelNames('product_types')
    loadRelNames('product_materials')
    loadRelNames('product_sizes')
    loadRelNames('brands')
    const relName = function (rec, field, collection) {
      try {
        const id = rec.getString(field) || ''
        if (!id) return ''
        const map = relNames[collection] || {}
        return map[id] || ''
      } catch (_) {
        return ''
      }
    }

    const num = function (v) {
      if (v === '' || v === undefined || v === null) return ''
      const n = parseFloat(String(v).replace(',', '.'))
      if (isNaN(n)) return String(v)
      return n.toFixed(2).replace('.', ',')
    }
    const cell = function (v) {
      const s = v === undefined || v === null ? '' : String(v)
      if (/[",;\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"'
      return s
    }

    // ── 5. Foto: interna via filesystem do PocketBase, externa via $http ────
    const MAX_PHOTO_BYTES = 15 * 1024 * 1024
    const safe = function (input, fallback) {
      const s = String(input || '')
        .normalize('NFKD')
        .replace(/[^\w\s.-]/g, '')
        .trim()
        .replace(/\s+/g, '_')
      return s || fallback
    }
    const extFromNameOrUrl = function (nameOrUrl) {
      const clean = String(nameOrUrl).split('?')[0].split('#')[0]
      const parts = clean.split('/')
      const name = parts[parts.length - 1] || ''
      const dot = name.lastIndexOf('.')
      if (dot < 0 || dot === name.length - 1) return 'jpg'
      const ext = name.substring(dot + 1).toLowerCase()
      if (ext === 'jpeg') return 'jpg'
      if (ext === 'jpg' || ext === 'png' || ext === 'webp' || ext === 'gif') return ext
      return 'jpg'
    }
    let baseUrl = ''
    try {
      baseUrl = $app.settings().meta.appUrl || ''
    } catch (_) {
      baseUrl = ''
    }
    const absoluteUrl = function (u) {
      const s = String(u || '').trim()
      if (!s || /^https?:\/\//i.test(s)) return s
      if (s.charAt(0) === '/') return baseUrl + s
      return baseUrl + '/' + s
    }
    // nome do arquivo dentro do ZIP: <código>.<ext>, desambiguado _2, _3…
    const usedPhotoNames = {}
    const photoNameFor = function (p) {
      let url = ''
      let internal = false
      let photos = []
      try {
        photos = p.get('photos') || []
      } catch (_) {
        photos = []
      }
      if (photos && photos.length > 0) {
        internal = true
        url = photos[0]
      } else {
        url = absoluteUrl(p.getString('image_url'))
      }
      if (!url) return { name: '', url: '', internal: false }
      const base = safe(p.getString('code') || p.id, p.id)
      let fileName2 = base + '.' + extFromNameOrUrl(url)
      let n2 = 2
      while (usedPhotoNames[fileName2]) {
        fileName2 = base + '_' + n2++ + '.' + extFromNameOrUrl(url)
      }
      usedPhotoNames[fileName2] = true
      return { name: fileName2, url: url, internal: internal }
    }
    const fetchPhotoBytes = function (info, p) {
      if (info.internal) {
        try {
          const fsys = $app.newFilesystem()
          let reader = null
          try {
            const fileKey = p.baseFilesPath() + '/' + info.url
            reader = fsys.getReader(fileKey)
            const raw = toBytes(reader)
            if (!raw || raw.length === 0) {
              return { bytes: null, err: 'arquivo interno vazio' }
            }
            return { bytes: raw, err: '' }
          } finally {
            try {
              if (reader) reader.close()
            } catch (_) {}
            try {
              fsys.close()
            } catch (_) {}
          }
        } catch (errInt) {
          return { bytes: null, err: 'arquivo interno: ' + (errInt.message || String(errInt)) }
        }
      }
      try {
        const res = $http.send({ url: info.url, method: 'GET', timeout: 10 })
        if (res.statusCode !== 200) return { bytes: null, err: 'HTTP ' + res.statusCode }
        if (!res.body || res.body.length === 0) {
          return { bytes: null, err: 'resposta vazia do servidor de imagem' }
        }
        return { bytes: res.body, err: '' }
      } catch (errExt) {
        return { bytes: null, err: 'download: ' + (errExt.message || String(errExt)) }
      }
    }

    // ── 6. Loop principal: foto + linha do CSV por produto ──────────────────
    const usedNames = {}
    for (let i = 0; i < records.length; i++) {
      const p = records[i]
      const info = photoNameFor(p)
      result.photos_total++

      let failMsg = ''
      if (!info.url) {
        result.photos_failed++
        if (result.photos_failed_list.length < 300) {
          result.photos_failed_list.push({ product: p.id, file: '', reason: 'sem foto' })
        }
      } else {
        const r = fetchPhotoBytes(info, p)
        let bytes = r.bytes
        failMsg = r.err
        if (bytes && bytes.length > MAX_PHOTO_BYTES) {
          bytes = null
          failMsg = 'foto maior que 15MB'
        }
        if (bytes && bytes.length > 0) {
          const ph = {}
          ph.product_id = p.id
          ph.filename = info.name
          ph.data_base64 = base64Encode(bytes)
          result.photos_ok++
          result.photos.push(ph)
        } else {
          result.photos_failed++
        }
        if (failMsg) {
          if (result.photos_failed_list.length < 300) {
            result.photos_failed_list.push({ product: p.id, file: info.name, reason: failMsg })
          }
        }
      }

      const row = {}
      row.id = p.id
      row.code = p.getString('code')
      row.sku_novo = p.getString('sku_novo')
      row.description = p.getString('description')
      row.nome_produto = p.getString('nome_produto') || p.getString('description')
      row.variacao = p.getString('variacao')
      row.type = relName(p, 'type', 'product_types')
      row.material = relName(p, 'material', 'product_materials')
      row.size = relName(p, 'size', 'product_sizes')
      row.category = ''
      row.brand = relName(p, 'marca_id', 'brands')
      row.quantity = p.getInt('quantity')
      row.qtde_inicial = p.getInt('qtde_inicial')
      row.qtde_loja_virtual = p.getBool('qtde_loja_virtual') ? 1 : 0
      row.cost_price = num(p.get('custo_unitario'))
      row.selling_price = num(p.get('selling_price'))
      row.location = p.getString('location')
      row.barcode = p.getString('codigo_barras')
      row.barcode_tecson = p.getString('codigo_barras_tecson')
      row.cod_produto_tecson = p.getString('codigo_produto_tecson')
      row.id_tecson = p.getString('id_tecson')
      row.observacoes = p.getString('observations')
      row.image_url = info.internal
        ? '/api/files/products/' + p.id + '/' + info.url
        : String(p.getString('image_url') || '')
      row.photo_files = info.url ? info.name : ''
      row.created = p.getString('created')
      row.updated = p.getString('updated')
      result.rows.push(row)
    }

    // ── 7. CSV de consignação APENAS no último lote ─────────────────────────
    if (page >= totalPages) {
      try {
        const csv = buildConsignmentCsv()
        result.consignment_csv_base64 = base64Encode(utf8Bytes(csv))
      } catch (errC) {
        result.photos_failed_list.push({
          product: 'consignacao',
          file: '',
          reason: 'CSV de consignação: ' + (errC.message || String(errC)),
        })
      }
    }

    return e.json(200, result)

    // ═════════════════════════════════════════════════════════════════════════
    // CSV de consignação: maletas/entregas (com blocos e preço gravados) + posses
    // ═══════════════ ent════════════════════════════════════════════════════════
    function buildConsignmentCsv() {
      const lines = []
      // ---------- MALETAS (reseller_deliveries: items JSON + blocos) ----------
      lines.push('CONSIGNACAO;MALETAS')
      lines.push(
        'ID;Codigo Entrega;Revendedora;Status;Data Entrega;Prazo Devolucao;Total Itens;Valor Total;Termo Assinado',
      )
      const deliveries = $app.findRecordsByFilter('reseller_deliveries', '', '-created', 0, 0)
      for (let di = 0; di < deliveries.length; di++) {
        const d = deliveries[di]
        let resellerName = ''
        try {
          const r = $app.findRecordById('resellers', d.getString('reseller'))
          resellerName = r.getString('name')
        } catch (_) {
          resellerName = d.getString('reseller')
        }
        const items = safeParseJson(d.getString('items') || '[]')
        let blocksCount = 0
        const snap = safeParseJson(d.getString('blocks_snapshot') || '[]')
        for (let bi = 0; bi < snap.length; bi++) {
          if (snap[bi] && snap[bi].piece_ids && snap[bi].piece_ids.length) blocksCount++
        }
        lines.push(
          [
            d.id,
            d.getString('code'),
            resellerName,
            d.getString('status'),
            d.getString('created'),
            d.getString('return_deadline'),
            d.getInt('total_items_count'),
            num(d.get('total_value')),
            d.getString('signed_at') ? 'Sim' : 'Não',
          ]
            .map(cell)
            .join(';'),
        )
      }

      // ---------- ITENS DAS MALETAS (preço gravado na entrega) ----------
      lines.push('')
      lines.push('CONSIGNACAO;ITENS DAS MALETAS')
      lines.push(
        'Entrega;Codigo Entrega;Revendedora;Codigo;Nome;Variacao;Quantidade;Preco Venda;Subtotal',
      )
      for (let di2 = 0; di2 < deliveries.length; di2++) {
        const d2 = deliveries[di2]
        let resellerName2 = ''
        try {
          const r2 = $app.findRecordById('resellers', d2.getString('reseller'))
          resellerName2 = r2.getString('name')
        } catch (_2) {
          resellerName2 = d2.getString('reseller')
        }
        const items2 = safeParseJson(d2.getString('items') || '[]')
        for (let ii = 0; ii < items2.length; ii++) {
          const it = items2[ii]
          lines.push(
            [
              d2.id,
              d2.getString('code'),
              resellerName2,
              it.code || '',
              it.description || '',
              it.variacao || '',
              it.quantity || 0,
              num(it.selling_price),
              num(it.subtotal),
            ]
              .map(cell)
              .join(';'),
          )
        }
      }

      // ---------- POSSES (reseller_stock_items agrupadas por revendedora) ----
      lines.push('')
      lines.push('CONSIGNACAO;POSSES')
      lines.push('Revendedora;Codigo;Nome;Quantidade;Preco Venda')
      const posses = $app.findRecordsByFilter(
        'reseller_stock_items',
        'quantity > 0',
        'created',
        0,
        0,
      )
      for (let pi = 0; pi < posses.length; pi++) {
        const it = posses[pi]
        let prodCode = ''
        let prodName = ''
        try {
          const pr = $app.findRecordById('products', it.getString('product'))
          prodCode = pr.getString('code')
          prodName = pr.getString('nome_produto') || pr.getString('description')
        } catch (_3) {}
        let resellerName3 = ''
        try {
          const r3 = $app.findRecordById('resellers', it.getString('reseller'))
          resellerName3 = r3.getString('name')
        } catch (_4) {
          resellerName3 = it.getString('reseller individual')
        }
        lines.push(
          [resellerName3, prodCode, prodName, it.getInt('quantity'), num(it.get('selling_price'))]
            .map(cell)
            .join(';'),
        )
      }
      return lines.join('\r\n') + '\r\n'
    }

    // JSON parse tolerante (items/blocks_snapshot podem vir como string)
    function safeParseJson(s) {
      if (!s) return []
      try {
        const v = JSON.parse(s)
        return v
      } catch (_) {
        return []
      }
    }
  },
  $apis.requireAuth(),
)
