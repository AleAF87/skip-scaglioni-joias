import pb from '@/lib/pocketbase/client'
import {
  Brand,
  Reseller,
  ProductCategory,
  Product,
  ProductVariation,
  InitialStock,
  ProductType,
  ProductMaterial,
} from '@/types'

export interface StockDistributionItem {
  id: string
  localizacao:
    | 'Estoque geral'
    | 'Loja física'
    | 'Revendedora'
    | 'Estoque separado para e-commerce'
    | string
  resellerId?: string
  resellerName?: string
  quantidade: number
}

export interface ProductVariationInput {
  attributeName: string // 'tamanho' | 'aro' | 'cor' | 'modelo' | string
  attributeValue: string // '15', '16', 'prata', 'dourado'
  sku: string
  price: number
  initialQuantity: number // Qtde. Inicial Geral (estoque único)
  distribution?: StockDistributionItem[] // legado/opcional
  imageFile?: File | null
  imageUrl?: string
}

export interface GalleryImageItem {
  id: string
  file?: File
  previewUrl: string
  isPrincipal: boolean
}

export interface CreateProductPayload {
  produto_id: string
  nome_produto: string
  marca_id?: string
  fornecedor?: string
  categoria_ids: string[]
  description: string
  custo_unitario?: number
  selling_price: number
  preco_promocional?: number
  altura_cm?: number
  largura_cm?: number
  comprimento_cm?: number
  peso_g?: number
  publicar_no_ecommerce: boolean
  destaque_ecommerce: boolean
  slug: string
  qtde_inicial: number
  qtde_loja_virtual?: number // interruptor: 1 = publicado no e-commerce, 0 = não
  distribution?: StockDistributionItem[]
  has_variations: boolean
  variations: ProductVariationInput[]
  galleryImages: GalleryImageItem[]
}

export const productCreationService = {
  /**
   * Helper para formatar slug
   */
  slugify(text: string): string {
    return text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  },

  /**
   * Garante slug único verificando duplicatas no banco
   */
  async generateUniqueSlug(baseName: string): Promise<string> {
    const raw = this.slugify(baseName)
    const baseSlug = raw || 'produto'

    try {
      const existing = await pb.collection('products').getFullList({
        filter: `slug ~ '${baseSlug}' || slug_scaglioni ~ '${baseSlug}'`,
        fields: 'slug,slug_scaglioni',
      })

      const usedSlugs = new Set<string>()
      existing.forEach((p: any) => {
        if (p.slug) usedSlugs.add(p.slug)
        if (p.slug_scaglioni) usedSlugs.add(p.slug_scaglioni)
      })

      if (!usedSlugs.has(baseSlug)) {
        return baseSlug
      }

      let counter = 1
      while (usedSlugs.has(`${baseSlug}-${counter}`)) {
        counter++
      }
      return `${baseSlug}-${counter}`
    } catch {
      return baseSlug
    }
  },

  /**
   * Gera produto_id sequencial legível
   */
  generateProductIdentifier(): string {
    const ts = Date.now().toString().slice(-6)
    const rnd = Math.floor(1000 + Math.random() * 9000)
    return `PROD-${ts}-${rnd}`
  },

  /**
   * SKU alfabética de e-commerce (v0.0.215, NOVA REGRA): DISTINTA do código numérico.
   * Gerada SOMENTE pelo hook do servidor (products_code_sequence.js) na criação:
   * TIPO + METAL + iniciais do nome livre + numerador de 2 dígitos (ex.: BROULCPV01).
   * Aqui é apenas espelho da última SKU retornada pela criação, para exibição pós-salvar.
   */
  lastGeneratedEcommerceSku: '' as string,

  /**
   * Cache das categorias carregadas (para derivar tipo/metal da SKU e-commerce).
   */
  categoriesCache: [] as ProductCategory[],

  /**
   * Normaliza texto para casar categoria (CAIXA ALTA) com as relações
   * product_types/product_materials (Nome Próprio): sem acentos, maiúsculas,
   * só letras e números.
   */
  relationKeyOf(text: string): string {
    return String(text || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
  },

  /**
   * NOVA REGRA de SKU e-commerce (v0.0.215): deriva dicas de TIPO e METAL
   * a partir das categorias selecionadas no cadastro/edição manual. O TIPO é a
   * categoria não-metal e o METAL a categoria de grupo 'metal' (quando houver).
   * Enviadas ao backend como query params (skuTipo/skuMetal) — o backend é a
   * fonte da geração (criação E edição de produtos).
   */
  /**
   * Ordem de derivação (v0.0.334): a PRIMEIRA categoria de CADA grupo, na ordem
   * de seleção — não mais pela marcação is_principal (que marca só a primeira
   * geral e deixava o material vazio quando TIPO era marcado primeiro).
   * Categoria com grupo vazio NÃO deriva nada.
   */
  deriveGroupFirsts(categoriaIds: string[], categories: ProductCategory[]) {
    let tipo = ''
    let metal = ''
    for (const catId of categoriaIds || []) {
      const cat = categories.find((c) => c.id === catId)
      if (!cat) continue
      const group = (cat.group || '').trim().toLowerCase()
      if (group === 'tipo' && !tipo) tipo = (cat.name || '').trim()
      if (group === 'metal' && !metal) metal = (cat.name || '').trim()
    }
    return { tipo, metal }
  },

  deriveSkuHints(
    categoriaIds: string[],
    categories: ProductCategory[],
  ): { tipo: string; metal: string } {
    const firsts = this.deriveGroupFirsts(categoriaIds, categories)
    // Compatibilidade legada: quando os grupos não estão preenchidos nas
    // categorias, cai no heurístico antigo (não-metal = tipo, metal pelo nome).
    if (!firsts.tipo && !firsts.metal) {
      const hints = { tipo: '', metal: '' }
      for (const catId of categoriaIds || []) {
        const cat = categories.find((c) => c.id === catId)
        if (!cat) continue
        const group = (cat.group || '').trim()
        const isMetal =
          group === 'metal' ||
          (!group && /^(PRATA|OURO|RODIO|RÓDIO|AÇO|ACO|INOX|BANHO|DOURAD)/i.test(cat.name || ''))
        if (isMetal && !hints.metal) {
          hints.metal = (cat.name || '').trim()
        } else if (!isMetal && !hints.tipo) {
          hints.tipo = (cat.name || '').trim()
        }
      }
      return hints
    }
    return { tipo: firsts.tipo, metal: firsts.metal }
  },

  /**
   * Resolve os IDs das relações `type` (product_types) e `material`
   * (product_materials) a partir das categorias marcadas no cadastro/edição:
   * o primeiro Tipo marcado (categoria não-metal) casa com product_types por
   * nome (chave de letras/números sem acento) e o primeiro Metal marcado
   * (grupo 'metal') casa com product_materials. Retorna '' quando não há
   * relação correspondente — nunca inventa ID.
   */
  async resolveTypeMaterialIds(
    categoriaIds: string[],
    categories: ProductCategory[],
  ): Promise<{ typeId: string; materialId: string }> {
    const hints = this.deriveSkuHints(categoriaIds, categories)
    let typeId = ''
    let materialId = ''
    try {
      if (hints.tipo) {
        const wanted = this.relationKeyOf(hints.tipo)
        const list = await pb.collection('product_types').getFullList<ProductType>()
        typeId = list.find((t) => this.relationKeyOf(t.name) === wanted)?.id || ''
      }
      if (hints.metal) {
        const wanted = this.relationKeyOf(hints.metal)
        const list = await pb.collection('product_materials').getFullList<ProductMaterial>()
        materialId = list.find((m) => this.relationKeyOf(m.name) === wanted)?.id || ''
      }
    } catch (err) {
      console.warn('Erro ao resolver relações type/material:', err)
    }
    return { typeId, materialId }
  },

  /**
   * SKU alfabética de e-commerce do último produto criado nesta sessão do modal
   * (somente leitura; nunca sobrescreve sku_novo nem codigo_barras).
   */
  previewEcommerceSkuFor(product: Product): string {
    return (product.sku_ecommerce || '').trim() || this.lastGeneratedEcommerceSku
  },

  /**
   * Valida código de barras duplicado
   */
  async checkBarcodeUnique(barcode: string, ignoreProductId?: string): Promise<boolean> {
    const clean = barcode.trim()
    if (!clean) return true

    try {
      const q = clean.replace(/'/g, "\\'")
      const filter = `codigo_barras = '${q}' || codigo_barras_tecson = '${q}'`
      const list = await pb.collection('products').getList(1, 2, { filter })
      if (list.totalItems === 0) return true
      if (ignoreProductId && list.items.length === 1 && list.items[0].id === ignoreProductId) {
        return true
      }
      return false
    } catch {
      return true
    }
  },

  /**
   * Busca marcas disponíveis
   */
  async getBrands(): Promise<Brand[]> {
    return pb.collection('brands').getFullList<Brand>({ sort: 'name' })
  },

  /**
   * Cadastra marca inline
   */
  async createBrandInline(name: string): Promise<Brand> {
    const trimmed = name.trim()
    const slug = this.slugify(trimmed)
    return pb.collection('brands').create<Brand>({
      name: trimmed,
      slug: slug || `marca-${Date.now()}`,
    })
  },

  /**
   * Busca revendedoras ativas
   */
  async getActiveResellers(): Promise<Reseller[]> {
    return pb.collection('resellers').getFullList<Reseller>({
      filter: "status = 'active'",
      sort: 'name',
    })
  },

  /**
   * Busca todas as categorias ativas (não arquivadas por padrão)
   */
  async getCategories(includeArchived = false): Promise<ProductCategory[]> {
    const filter = includeArchived ? undefined : 'archived != true'
    const cats = await pb.collection('product_categories').getFullList<ProductCategory>({
      filter,
      sort: 'name',
    })
    // Cache para derivar dicas de tipo/metal da SKU e-commerce no saveFullProduct
    this.categoriesCache = cats
    return cats
  },

  /**
   * Cadastra fornecedores conhecidos da lista de produtos atuais
   */
  async getKnownSuppliers(): Promise<string[]> {
    try {
      const records = await pb.collection('products').getFullList({
        fields: 'fornecedor',
        filter: "fornecedor != ''",
      })
      const set = new Set<string>()
      records.forEach((r: any) => {
        if (r.fornecedor && typeof r.fornecedor === 'string') {
          set.add(r.fornecedor.trim())
        }
      })
      return Array.from(set).sort()
    } catch {
      return []
    }
  },

  /**
   * Salva o produto completo com todas as entidades associadas
   */
  async saveFullProduct(payload: CreateProductPayload): Promise<Product> {
    // 1. Monta FormData com campos de texto e a imagem principal (se houver)
    const formData = new FormData()

    formData.append('produto_id', payload.produto_id)
    formData.append('nome_produto', payload.nome_produto.trim())
    formData.append('description', payload.description.trim() || payload.nome_produto.trim())
    // Código (code / sku_novo / codigo_barras / sku_interno) NÃO é enviado: o hook do servidor gera na criação
    if (payload.marca_id) {
      formData.append('marca_id', payload.marca_id)
    }
    if (payload.fornecedor?.trim()) {
      formData.append('fornecedor', payload.fornecedor.trim())
    }

    formData.append('selling_price', String(payload.selling_price || 0))
    if (typeof payload.custo_unitario === 'number') {
      formData.append('custo_unitario', String(payload.custo_unitario))
      formData.append('invested_value', String(payload.custo_unitario))
    }
    if (typeof payload.preco_promocional === 'number' && payload.preco_promocional > 0) {
      formData.append('preco_promocional', String(payload.preco_promocional))
    }

    if (payload.altura_cm) formData.append('altura_cm', String(payload.altura_cm))
    if (payload.largura_cm) formData.append('largura_cm', String(payload.largura_cm))
    if (payload.comprimento_cm) formData.append('comprimento_cm', String(payload.comprimento_cm))
    if (payload.peso_g) formData.append('peso_g', String(payload.peso_g))

    formData.append('publicar_no_ecommerce', payload.publicar_no_ecommerce ? 'true' : 'false')
    formData.append(
      'destaque_ecommerce',
      payload.publicar_no_ecommerce && payload.destaque_ecommerce ? 'true' : 'false',
    )
    formData.append('slug', payload.slug)
    formData.append('ativo_interno', 'true')
    formData.append('status', 'available')

    // Estoque inicial e alerta
    const totalQty = payload.has_variations
      ? payload.variations.reduce((sum, v) => sum + (v.initialQuantity || 0), 0)
      : payload.qtde_inicial || 0

    formData.append('quantity', String(totalQty))
    formData.append('qtde_inicial', String(totalQty))
    // qtde_loja_virtual é apenas interruptor (1 = publicado, 0 = não publicado)
    const virtualQty = payload.qtde_loja_virtual ? 1 : 0
    formData.append('qtde_loja_virtual', String(virtualQty))
    // Alerta de estoque Scaglioni: 30% da quantidade inicial
    const minAlert = Math.max(1, Math.round(totalQty * 0.3))
    formData.append('minimum_quantity', String(minAlert))

    // Se houver imagem principal selecionada na galeria
    const principalImage =
      payload.galleryImages.find((img) => img.isPrincipal) || payload.galleryImages[0]
    if (principalImage?.file) {
      formData.append('photos', principalImage.file)
    }

    // Relações type/material (v0.0.255): derivadas das categorias marcadas
    // (primeiro Tipo não-metal -> product_types; primeiro Metal -> product_materials).
    // O hook do servidor também resolve/grava a partir das categorias; enviar aqui
    // garante que o cadastro manual grave as relações de imediato.
    try {
      const relIds = await this.resolveTypeMaterialIds(payload.categoria_ids, this.categoriesCache)
      if (relIds.typeId) formData.append('type', relIds.typeId)
      if (relIds.materialId) formData.append('material', relIds.materialId)
    } catch (relErr) {
      console.warn('Erro ao derivar type/material das categorias:', relErr)
    }

    // Criar o produto. O código é gerado SOMENTE pelo hook do servidor (products_code_sequence.js),
    // de forma transacional, no ato da criação. Se outro cadastro pegar o mesmo código ao mesmo tempo,
    // o servidor recusa com 400: tenta de novo (o hook então atribui o próximo código livre).
    // NOVA REGRA de SKU e-commerce (v0.0.215): dicas de tipo/metal vão como QUERY PARAMS
    // (skuTipo/skuMetal) para o hook gerar TIPO+METAL+iniciais+numerador no backend.
    // payload.categoria_ids (não o payload inteiro): deriveSkuHints espera string[]
    const skuHints = this.deriveSkuHints(payload.categoria_ids, this.categoriesCache)
    const createOptions: any = { query: {} as Record<string, string> }
    if (skuHints.tipo) createOptions.query.skuTipo = skuHints.tipo
    if (skuHints.metal) createOptions.query.skuMetal = skuHints.metal

    const MAX_CREATE_ATTEMPTS = 3
    let productRecord: Product | null = null
    let lastError: any = null
    for (let attempt = 1; attempt <= MAX_CREATE_ATTEMPTS; attempt++) {
      try {
        productRecord = await pb.collection('products').create<Product>(formData, createOptions)
        break
      } catch (err: any) {
        lastError = err
        if (err?.status !== 400 || attempt === MAX_CREATE_ATTEMPTS) break
        await new Promise((resolve) =>
          setTimeout(resolve, 150 * attempt + Math.floor(Math.random() * 200)),
        )
      }
    }
    if (!productRecord) {
      if (lastError?.status === 400) {
        throw new Error(
          'Não foi possível salvar o produto: o código foi disputado por outro cadastro ao mesmo tempo. Tente salvar novamente.',
        )
      }
      throw lastError
    }
    const createdProduct = productRecord
    const productId = createdProduct.id
    // SKU alfabética de e-commerce (v0.0.215, nova regra TIPO+METAL+iniciais+numerador):
    // gerada pelo hook do servidor na criação (distinta do código numérico/código de
    // barras). O frontend NUNCA gera — apenas exibe o valor retornado pelo backend.
    const generatedEcommerceSku = (productRecord.sku_ecommerce || '').trim()
    productCreationService.lastGeneratedEcommerceSku = generatedEcommerceSku

    // Variações: a etiqueta precisa carregar o código completo e legível da peça
    // (ex.: "1107 Aro 16"), nunca apenas o código do produto-pai.
    const finalCode = createdProduct.code || createdProduct.sku_novo || ''
    const variations = payload.variations.map((v, idx) => ({
      ...v,
      sku: `${finalCode} ${v.attributeValue.trim() || `V${idx + 1}`}`,
    }))

    // 2. Vínculos de Categorias (product_category_links)
    if (payload.categoria_ids.length > 0) {
      try {
        await Promise.all(
          payload.categoria_ids.map((catId, idx) =>
            pb.collection('product_category_links').create({
              product: productId,
              category: catId,
              is_principal: idx === 0,
            }),
          ),
        )
      } catch (catErr) {
        console.warn('Erro ao criar links de categorias:', catErr)
      }
    }

    // 3. Salvar galeria de imagens na coleção product_images
    if (payload.galleryImages.length > 0) {
      for (let i = 0; i < payload.galleryImages.length; i++) {
        const item = payload.galleryImages[i]
        try {
          const imgFormData = new FormData()
          imgFormData.append('product', productId)
          imgFormData.append('is_principal', item.isPrincipal ? 'true' : 'false')
          imgFormData.append('sort_order', String(i))
          imgFormData.append('origem', 'Cadastro Manual')
          if (item.file) {
            imgFormData.append('file', item.file)
          }
          await pb.collection('product_images').create(imgFormData)
        } catch (imgErr) {
          console.warn('Erro ao salvar imagem da galeria:', imgErr)
        }
      }
    }

    // 4. Salvar Estoque Inicial e Distribuições por Localização (initial_stocks)
    try {
      if (payload.has_variations && payload.variations.length > 0) {
        // Registra estoque inicial detalhado por variação (estoque único)
        for (const variation of variations) {
          const varDistDetails: any = {
            loja_fisica: variation.initialQuantity || 0,
            expedicao: 0,
            revendedoras: [] as any[],
          }

          await pb.collection('initial_stocks').create({
            product: productId,
            origem: 'Manual - Variação',
            id_origem: variation.sku,
            quantidade: variation.initialQuantity,
            localizacao: 'Distribuição Inicial',
            data_registro: new Date().toISOString(),
            is_ativo: true,
            detalhes_distribuicao: varDistDetails,
          })
        }
      } else {
        // Distribuição do produto simples (estoque único):
        // tudo vai para o estoque geral; qtde_loja_virtual é apenas interruptor de publicação
        const distDetails: any = {
          loja_fisica: payload.qtde_inicial || 0,
          expedicao: 0,
          revendedoras: [] as any[],
        }

        if (Array.isArray(payload.distribution) && payload.distribution.length > 0) {
          distDetails.loja_fisica = 0
          distDetails.expedicao = 0
          for (const d of payload.distribution) {
            if (d.localizacao === 'Estoque geral' || d.localizacao === 'Loja física') {
              distDetails.loja_fisica += d.quantidade
            } else if (d.localizacao === 'Estoque separado para e-commerce') {
              distDetails.expedicao += d.quantidade
            } else if (d.localizacao === 'Revendedora' && d.resellerId) {
              distDetails.revendedoras.push({
                reseller_id: d.resellerId,
                reseller_name: d.resellerName,
                quantidade: d.quantidade,
              })
              await this.assignResellerStock(
                productId,
                d.resellerId,
                d.quantidade,
                payload.selling_price,
              )
            }
          }
        }

        await pb.collection('initial_stocks').create({
          product: productId,
          origem: 'Manual',
          id_origem: payload.produto_id,
          quantidade: payload.qtde_inicial,
          localizacao: 'Entrada Inicial',
          data_registro: new Date().toISOString(),
          is_ativo: true,
          detalhes_distribuicao: distDetails,
        })
      }
    } catch (stockErr) {
      console.warn('Erro ao salvar initial_stocks:', stockErr)
    }

    // 5. Salvar Variações se houver
    if (payload.has_variations && payload.variations.length > 0) {
      for (const v of variations) {
        try {
          const varPayload: any = {
            product: productId,
            sku: v.sku,
            attributes: { [v.attributeName]: v.attributeValue },
            price: v.price,
            quantity: v.initialQuantity,
          }
          await pb.collection('product_variations').create(varPayload)
        } catch (vErr) {
          console.warn('Erro ao salvar variação:', vErr)
        }
      }
    }

    // Retorna o produto recém-criado recarregado do banco com expansions
    return pb.collection('products').getOne<Product>(productId, {
      expand: 'type,material,size,marca_id',
    })
  },

  /**
   * Atualiza um produto existente a partir do ProductForm (modo edição).
   * Grava campos escalares + relações type/material + dicas de SKU do hook
   * (query params skuTipo/skuMetal), vínculos de categorias, galeria
   * (novas fotos em product_images, troca de capa) e variações (cria novas,
   * atualiza preço/quantidade das existentes, remove as que sumiram).
   * Estoque: NÃO toca em quantity/qtde_inicial/minimum_quantity — a gestão
   * de estoque continua sendo feita pela página de Estoque.
   */
  async updateFullProduct(
    productId: string,
    payload: CreateProductPayload,
    skuHints: { tipo: string; metal: string },
  ): Promise<Product> {
    const formData = new FormData()
    formData.append('nome_produto', payload.nome_produto.trim())
    formData.append('description', payload.description.trim() || payload.nome_produto.trim())
    if (payload.marca_id) formData.append('marca_id', payload.marca_id)
    else formData.append('marca_id+', '')
    if (payload.fornecedor?.trim()) formData.append('fornecedor', payload.fornecedor.trim())
    else formData.append('fornecedor+', '')

    formData.append('selling_price', String(payload.selling_price || 0))
    if (typeof payload.custo_unitario === 'number') {
      formData.append('custo_unitario', String(payload.custo_unitario))
      formData.append('invested_value', String(payload.custo_unitario))
    } else {
      formData.append('custo_unitario+', '')
      formData.append('invested_value+', '')
    }
    if (typeof payload.preco_promocional === 'number' && payload.preco_promocional > 0) {
      formData.append('preco_promocional', String(payload.preco_promocional))
    } else {
      formData.append('preco_promocional+', '')
    }

    const dims: Array<[string, number | undefined]> = [
      ['altura_cm', payload.altura_cm],
      ['largura_cm', payload.largura_cm],
      ['comprimento_cm', payload.comprimento_cm],
      ['peso_g', payload.peso_g],
    ]
    for (const [field, value] of dims) {
      if (typeof value === 'number') formData.append(field, String(value))
      else formData.append(field + '+', '')
    }

    formData.append('publicar_no_ecommerce', payload.publicar_no_ecommerce ? 'true' : 'false')
    formData.append(
      'destaque_ecommerce',
      payload.publicar_no_ecommerce && payload.destaque_ecommerce ? 'true' : 'false',
    )
    // Interruptor de publicação: 1 = publicado, 0 = não publicado (nunca saldo)
    formData.append('qtde_loja_virtual', payload.publicar_no_ecommerce ? '1' : '0')
    if (payload.slug?.trim()) formData.append('slug', payload.slug.trim())

    // SKU E-commerce regenerada/editada no modal (modo edição): grava o valor
    // vindo do formulário. Vazio/nulo = mantém a SKU existente do produto.
    const skuEcommerce = (
      payload as CreateProductPayload & { sku_ecommerce?: string }
    ).sku_ecommerce?.trim()
    if (skuEcommerce) {
      formData.append('sku_ecommerce', skuEcommerce)
    }

    // Relações type/material derivadas das categorias marcadas
    try {
      const relIds = await this.resolveTypeMaterialIds(payload.categoria_ids, this.categoriesCache)
      if (relIds.typeId) formData.append('type', relIds.typeId)
      if (relIds.materialId) formData.append('material', relIds.materialId)
    } catch (relErr) {
      console.warn('Erro ao derivar type/material das categorias:', relErr)
    }

    const updateOptions: any = { query: {} as Record<string, string> }
    if (skuHints.tipo) updateOptions.query.skuTipo = skuHints.tipo
    if (skuHints.metal) updateOptions.query.skuMetal = skuHints.metal

    const updated = await pb
      .collection('products')
      .update<Product>(productId, formData, updateOptions)

    // Vínculos de categorias: grava o estado final do formulário (sem duplicar
    // os que já existem) e apaga os desmarcados.
    try {
      const existingLinks = await pb.collection('product_category_links').getFullList({
        filter: `product = "${productId}"`,
      })
      for (const link of existingLinks) {
        if (!payload.categoria_ids.includes(link.category)) {
          await pb.collection('product_category_links').delete(link.id)
        }
      }
      for (let idx = 0; idx < payload.categoria_ids.length; idx++) {
        const catId = payload.categoria_ids[idx]
        if (existingLinks.some((l) => l.category === catId)) continue
        await pb.collection('product_category_links').create({
          product: productId,
          category: catId,
          is_principal: idx === 0,
        })
      }
    } catch (catErr) {
      console.warn('Erro ao atualizar links de categorias:', catErr)
    }

    // Galeria: cria registros para fotos novas e mantém os existentes.
    // O novo registro com is_principal=true vira a capa do produto (campo photos).
    try {
      const principalImage =
        payload.galleryImages.find((img) => img.isPrincipal) || payload.galleryImages[0]
      const principalHasFile = principalImage?.file instanceof File
      if (principalImage && principalHasFile && principalImage.file) {
        const capForm = new FormData()
        capForm.append('photos', principalImage.file)
        await pb.collection('products').update(productId, capForm)
      }

      for (let i = 0; i < payload.galleryImages.length; i++) {
        const item = payload.galleryImages[i]
        if (!item.file) continue // foto já existente: nada a gravar
        const imgFormData = new FormData()
        imgFormData.append('product', productId)
        imgFormData.append('is_principal', item.isPrincipal ? 'true' : 'false')
        imgFormData.append('sort_order', String(i))
        imgFormData.append('origem', 'Edição Manual')
        imgFormData.append('file', item.file)
        await pb.collection('product_images').create(imgFormData)
      }
    } catch (imgErr) {
      console.warn('Erro ao salvar imagens da galeria:', imgErr)
    }

    // Variações: cria novas, atualiza preço/quantidade das existentes (por SKU),
    // remove as que saíram do formulário.
    try {
      const existingVars = await pb.collection('product_variations').getFullList({
        filter: `product = "${productId}"`,
      })
      if (payload.has_variations) {
        for (const v of payload.variations) {
          const match = existingVars.find(
            (ev) =>
              ev.sku === v.sku ||
              (ev.attributes && ev.attributes[v.attributeName] === v.attributeValue),
          )
          if (match) {
            await pb.collection('product_variations').update(match.id, {
              attributes: { [v.attributeName]: v.attributeValue },
              price: v.price,
              quantity: typeof v.initialQuantity === 'number' ? v.initialQuantity : match.quantity,
            })
          } else {
            await pb.collection('product_variations').create({
              product: productId,
              sku: v.sku,
              attributes: { [v.attributeName]: v.attributeValue },
              price: v.price,
              quantity: v.initialQuantity,
            })
          }
        }
      }
      const keepSkus = new Set(payload.variations.map((v) => v.sku))
      for (const ev of existingVars) {
        if (!payload.has_variations || !keepSkus.has(ev.sku)) {
          await pb.collection('product_variations').delete(ev.id)
        }
      }
    } catch (varErr) {
      console.warn('Erro ao atualizar variações:', varErr)
    }

    // Recarrega com expansions, como na criação
    return pb.collection('products').getOne<Product>(productId, {
      expand: 'type,material,size,marca_id',
    })
  },

  /**
   * Aloca estoque na tabela reseller_stock_items se distribuído para revendedora
   */
  async assignResellerStock(
    productId: string,
    resellerId: string,
    qty: number,
    sellingPrice: number,
  ) {
    if (!resellerId || qty <= 0) return
    try {
      const existing = await pb.collection('reseller_stock_items').getList(1, 1, {
        filter: `reseller = '${resellerId}' && product = '${productId}'`,
      })
      if (existing.totalItems > 0) {
        const item = existing.items[0]
        await pb.collection('reseller_stock_items').update(item.id, {
          quantity: (item.quantity || 0) + qty,
          selling_price: sellingPrice,
        })
      } else {
        await pb.collection('reseller_stock_items').create({
          reseller: resellerId,
          product: productId,
          quantity: qty,
          selling_price: sellingPrice,
        })
      }
    } catch (err) {
      console.warn('Erro ao atribuir estoque da revendedora:', err)
    }
  },

  /**
   * Registra alteração de preços no histórico
   */
  async recordPriceChange(
    productId: string,
    oldSell: number,
    newSell: number,
    oldPromo?: number,
    newPromo?: number,
    oldCost?: number,
    newCost?: number,
    motivo = 'Edição de produto',
  ) {
    try {
      const currentAuthUser = pb.authStore.model?.id
      await pb.collection('product_price_history').create({
        product: productId,
        preco_venda_anterior: oldSell,
        preco_venda_novo: newSell,
        preco_promocional_anterior: oldPromo,
        preco_promocional_novo: newPromo,
        custo_unitario_anterior: oldCost,
        custo_unitario_novo: newCost,
        responsavel: currentAuthUser || null,
        motivo,
      })
    } catch (err) {
      console.warn('Erro ao gravar product_price_history:', err)
    }
  },
}
