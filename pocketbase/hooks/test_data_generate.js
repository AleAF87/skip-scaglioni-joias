// Ferramentas de teste — GERAÇÃO de produtos de teste (somente superadmin).
// Cria produtos "Teste 01", "Teste 02"... SOMENTE com estoque físico:
// nada vai para maleta/posse de revendedora (montagem de maleta fica manual).
// JSVM (Skip Cloud): handler isolado — sem require, sem spread de objeto,
// sem specifier de módulo Node. Lógica toda inline no handler.
// Código numérico segue a regra do products_code_sequence.js (piso 1000,
// pulando números já ocupados) e a SKU e-commerce segue products_sku_rule.js.
routerAdd(
  'POST',
  '/backend/v1/test-data/generate',
  (e) => {
    const auth = e.auth
    if (!auth || auth.getString('role') !== 'superadmin') {
      throw new ForbiddenError('Apenas o Super Administrador pode gerar dados de teste.')
    }

    let count = 80
    try {
      const body = e.requestInfo().body || {}
      count = parseInt(body.count, 10)
    } catch (_) {}
    if (isNaN(count) || count < 1) count = 80
    if (count > 500) count = 500

    const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1))
    const pickId = (ids) => (ids && ids.length ? ids[Math.floor(Math.random() * ids.length)] : '')

    const collectIds = (col, filter) => {
      const ids = []
      try {
        let page = 1
        while (true) {
          const recs = $app.findRecordsByFilter(col, filter || '', '', 500, (page - 1) * 500)
          if (!recs || recs.length === 0) break
          for (let i = 0; i < recs.length; i++) ids.push(recs[i].id)
          if (recs.length < 500) break
          page++
        }
      } catch (_) {}
      return ids
    }

    const typeIds = collectIds('product_types', '')
    const materialIds = collectIds('product_materials', '')
    const sizeIds = collectIds('product_sizes', '')
    const categoryIds = collectIds('product_categories', "group = 'tipo' && archived = false")

    const typeNameById = {}
    const metalNameById = {}
    try {
      const tRecs = $app.findRecordsByFilter('product_types', '', '', 500, 0)
      for (let i = 0; i < tRecs.length; i++) typeNameById[tRecs[i].id] = tRecs[i].getString('name')
    } catch (_) {}
    try {
      const mRecs = $app.findRecordsByFilter('product_materials', '', '', 500, 0)
      for (let i = 0; i < mRecs.length; i++) metalNameById[mRecs[i].id] = mRecs[i].getString('name')
    } catch (_) {}

    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .trim()
    const tipoLetters = (name) => {
      const t = normalize(name)
      const map = { BRINCO: 'BR', COLAR: 'CO', PULSEIRA: 'PU', ANEL: 'AN' }
      if (map[t]) return map[t]
      const words = t.split(' ')
      for (let i = 0; i < words.length; i++) if (map[words[i]]) return map[words[i]]
      return t.replace(/[^A-Z]/g, '').slice(0, 2)
    }
    const metalLetters = (name) => {
      const m = normalize(name)
      const map = { PRATA: 'PR', OURO: 'OU', RODIO: 'RO' }
      const words = m.split(' ')
      for (let i = 0; i < words.length; i++) if (map[words[i]]) return map[words[i]]
      return m.replace(/[^A-Z]/g, '').slice(0, 2)
    }

    // Números ocupados (mesma varredura do products_code_sequence.js)
    const used = {}
    let floor = 1000
    try {
      const seqRec = $app.findFirstRecordByFilter('app_sequences', "name = 'product_numeric_code'")
      const v = seqRec.getInt('current_value') || 0
      if (v > floor) floor = v
    } catch (_) {}
    try {
      let page = 1
      while (true) {
        const recs = $app.findRecordsByFilter('products', '', '', 1000, (page - 1) * 1000)
        if (!recs || recs.length === 0) break
        for (let i = 0; i < recs.length; i++) {
          const r = recs[i]
          const fields = [
            r.getString('code'),
            r.getString('sku_novo'),
            r.getString('codigo_barras_tecson'),
            r.getString('codigo_produto_tecson'),
            r.getString('codigo_barras'),
            r.getString('sku_interno'),
          ]
          for (let j = 0; j < fields.length; j++) {
            const f = (fields[j] || '').trim()
            if (/^\d+$/.test(f)) {
              const num = parseInt(f, 10)
              if (!isNaN(num)) used[num] = true
            }
          }
        }
        if (recs.length < 1000) break
        page++
      }
    } catch (_) {}

    const numbers = []
    let candidate = floor + 1
    if (candidate < 1001) candidate = 1001
    while (numbers.length < count) {
      if (!used[candidate]) numbers.push(candidate)
      candidate++
    }

    const col = $app.findCollectionByNameOrId('products')
    const linkCol = $app.findCollectionByNameOrId('product_category_links')
    const movCol = $app.findCollectionByNameOrId('stock_movements')
    const today = new Date().toISOString().slice(0, 10)
    const audiences = ['feminino', 'masculino', 'unissex']
    let created = 0

    for (let i = 0; i < count; i++) {
      const seqNum = numbers[i]
      const label = i < 9 ? 'Teste 0' + (i + 1) : 'Teste ' + (i + 1)
      const typeId = pickId(typeIds)
      const materialId = pickId(materialIds)
      const cost = randInt(8000, 60000) / 100 // R$ 80,00 a R$ 600,00
      const sell = Math.round(cost * (1 + randInt(35, 80) / 100) * 100) / 100
      const qty = randInt(1, 5)

      const rec = new Record(col)
      rec.set('nome_produto', label)
      rec.set('description', label)
      rec.set('code', String(seqNum))
      rec.set('sku_novo', String(seqNum))
      rec.set('sku_interno', String(seqNum))
      rec.set('codigo_barras', String(seqNum))
      if (typeId) rec.set('type', typeId)
      if (materialId) rec.set('material', materialId)
      const sizeId = pickId(sizeIds)
      if (sizeId) rec.set('size', sizeId)
      rec.set('target_audience', audiences[randInt(0, 2)])
      rec.set('custo_unitario', cost)
      rec.set('invested_value', cost)
      rec.set('selling_price', sell)
      rec.set('quantity', qty)
      rec.set('qtde_inicial', qty)
      rec.set('minimum_quantity', Math.max(1, Math.round(qty * 0.3)))
      rec.set('status', 'available')
      rec.set('entry_date', today)
      rec.set('qtde_loja_virtual', 0)
      rec.set('publicar_no_ecommerce', false)
      rec.set('ativo_interno', true)
      rec.set('variacao', '')
      rec.set('observations', '[DADOS-TESTE] Produto gerado pelas ferramentas de teste.')
      $app.save(rec)
      created++

      // SKU e-commerce pela regra existente: TIPO(2) + METAL(2) + iniciais do
      // nome livre ("Teste ..." = T) + numerador de 2 dígitos
      try {
        const prefix =
          tipoLetters(typeId ? typeNameById[typeId] : '') +
          metalLetters(materialId ? metalNameById[materialId] : '') +
          'T'
        if (prefix) {
          let n = 1
          while (n < 100) {
            const cand = prefix + (n < 10 ? '0' + n : String(n))
            let taken = false
            try {
              $app.findFirstRecordByFilter('products', "sku_ecommerce = '" + cand + "'")
              taken = true
            } catch (_) {}
            if (!taken) {
              rec.set('sku_ecommerce', cand)
              $app.save(rec)
              break
            }
            n++
          }
        }
      } catch (_) {}

      // Categoria aleatória (grupo tipo), quando houver cadastro auxiliar
      const catId = pickId(categoryIds)
      if (catId) {
        try {
          const link = new Record(linkCol)
          link.set('product', rec.id)
          link.set('category', catId)
          link.set('is_principal', true)
          $app.save(link)
        } catch (_) {}
      }

      // Movimentação de entrada marcada como dado de teste
      try {
        const mov = new Record(movCol)
        mov.set('product', rec.id)
        mov.set('tipo', 'entrada')
        mov.set('quantidade_anterior', 0)
        mov.set('quantidade_nova', qty)
        mov.set('diferenca', qty)
        mov.set('origem', 'geracao_teste')
        mov.set('operador', auth.id)
        mov.set('observacao', '[DADOS-TESTE] Entrada inicial do produto de teste ' + label)
        $app.save(mov)
      } catch (_) {}
    }

    // Avança a sequência global para o último número atribuído
    try {
      let seqRec = null
      try {
        seqRec = $app.findFirstRecordByFilter('app_sequences', "name = 'product_numeric_code'")
      } catch (_) {}
      if (seqRec) {
        seqRec.set('current_value', numbers[numbers.length - 1])
        $app.save(seqRec)
      } else {
        const seqCol = $app.findCollectionByNameOrId('app_sequences')
        const newSeq = new Record(seqCol)
        newSeq.set('name', 'product_numeric_code')
        newSeq.set('current_value', numbers[numbers.length - 1])
        $app.save(newSeq)
      }
    } catch (_) {}

    return e.json(200, {
      created: created,
      first_code: String(numbers[0]),
      last_code: String(numbers[numbers.length - 1]),
    })
  },
  $apis.requireAuth(),
)
