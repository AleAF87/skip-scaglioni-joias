import {
  productCreationService,
  CreateProductPayload,
  GalleryImageItem,
} from '@/services/productCreationService'
import { Product, ProductImage } from '@/types'
import { getFileUrl } from '@/lib/formatters'

/**
 * Estado do ProductForm (números guardados como TEXTO digitado quando vazios,
 * evitando "0" preso: digitar sobre o zero substitui em vez de concatenar).
 */
export interface ProductFormValues {
  // 1. Identificação
  produtoId: string
  nomeProduto: string
  marcaId: string
  fornecedor: string
  categoriaIds: string[]
  description: string
  // 2. Valores
  custoUnitario: number | string
  precoVenda: number | string
  precoPromocional: number | string
  // 3. Imagens e Medidas
  galleryImages: GalleryImageItem[]
  alturaCm: number | string
  larguraCm: number | string
  comprimentoCm: number | string
  pesoG: number | string
  // 4. Estoque Inicial
  quantidadeInicial: number | string
  // 5. E-commerce
  publicarNoEcommerce: boolean
  destaqueEcommerce: boolean
  slug: string
  // 6. Variações
  hasVariations: boolean
  variations: CreateProductPayload['variations']
}

export function emptyProductFormValues(): ProductFormValues {
  return {
    produtoId: '',
    nomeProduto: '',
    marcaId: '',
    fornecedor: '',
    categoriaIds: [],
    description: '',
    custoUnitario: '',
    precoVenda: '',
    precoPromocional: '',
    galleryImages: [],
    alturaCm: '',
    larguraCm: '',
    comprimentoCm: '',
    pesoG: '',
    quantidadeInicial: 0,
    publicarNoEcommerce: false,
    destaqueEcommerce: false,
    slug: '',
    hasVariations: false,
    variations: [],
  }
}

/** Dados do produto existente carregados fora do Product (links, galeria, variações). */
export interface ProductFormPreloaded {
  categoriaIds: string[]
  galleryImages: GalleryImageItem[]
  variations: CreateProductPayload['variations']
}

/**
 * Preenche o formulário a partir de um produto existente (modo edição).
 * Campos ausentes/nulos viram '' (texto digitado) ou false, como na criação.
 * `preloaded` traz o que não vive no registro do produto: vínculos de categorias
 * (tipo/metal), galeria de fotos (product_images) e variações (product_variations).
 */
export function buildProductFormValuesFromProduct(
  product: Product | null | undefined,
  preloaded?: ProductFormPreloaded,
): ProductFormValues {
  if (!product) return emptyProductFormValues()
  const num = (v: unknown): number | string =>
    v === null || v === undefined || v === ('' as unknown) || Number.isNaN(Number(v))
      ? ''
      : Number(v)
  const bool = (v: unknown) => v === true || v === 'true'
  const values: ProductFormValues = {
    ...emptyProductFormValues(),
    produtoId: product.produto_id || '',
    nomeProduto: product.nome_produto || product.description || '',
    marcaId: product.marca_id || '',
    fornecedor: (product as any).fornecedor || '',
    categoriaIds: preloaded?.categoriaIds ?? [],
    description: product.description || '',
    custoUnitario: num(product.custo_unitario),
    precoVenda: num(product.selling_price),
    precoPromocional: num(product.preco_promocional),
    galleryImages: preloaded?.galleryImages ?? [],
    alturaCm: num((product as any).altura_cm),
    larguraCm: num((product as any).largura_cm),
    comprimentoCm: num((product as any).comprimento_cm),
    pesoG: num((product as any).peso_g),
    quantidadeInicial: num(product.quantity),
    publicarNoEcommerce: bool(product.publicar_no_ecommerce),
    destaqueEcommerce: bool(product.destaque_ecommerce),
    slug: product.slug || '',
    hasVariations: (preloaded?.variations.length ?? 0) > 0,
    variations: preloaded?.variations ?? [],
  }
  return values
}

/** Constrói o payload de criação a partir dos valores do formulário. */
export function buildCreatePayloadFromValues(values: ProductFormValues): CreateProductPayload {
  return {
    produto_id: values.produtoId,
    nome_produto: values.nomeProduto.trim(),
    marca_id: values.marcaId || undefined,
    fornecedor: values.fornecedor.trim() || undefined,
    categoria_ids: values.categoriaIds,
    description: values.description.trim() || values.nomeProduto.trim(),
    custo_unitario: values.custoUnitario === '' ? undefined : Number(values.custoUnitario),
    selling_price: Number(values.precoVenda) || 0,
    preco_promocional: values.precoPromocional === '' ? undefined : Number(values.precoPromocional),
    altura_cm: values.alturaCm === '' ? undefined : Number(values.alturaCm),
    largura_cm: values.larguraCm === '' ? undefined : Number(values.larguraCm),
    comprimento_cm: values.comprimentoCm === '' ? undefined : Number(values.comprimentoCm),
    peso_g: values.pesoG === '' ? undefined : Number(values.pesoG),
    publicar_no_ecommerce: values.publicarNoEcommerce,
    destaque_ecommerce: values.publicarNoEcommerce && values.destaqueEcommerce,
    slug: (values.slug || productCreationService.slugify(values.nomeProduto)).trim(),
    qtde_inicial: Number(values.quantidadeInicial) || 0,
    qtde_loja_virtual: values.publicarNoEcommerce ? 1 : 0,
    has_variations: values.hasVariations,
    variations: values.variations,
    galleryImages: values.galleryImages,
  }
}

/** Histórico de preços: só grava quando há valor anterior informado (edição). */
export function buildPriceHistoryInput(values: ProductFormValues): {
  oldSell: number
  newSell: number
  oldPromo?: number
  newPromo?: number
  oldCost?: number
  newCost?: number
} | null {
  if (typeof values.precoVenda !== 'number') return null
  return {
    oldSell: 0,
    newSell: values.precoVenda,
    oldPromo: 0,
    newPromo: values.precoPromocional === '' ? undefined : Number(values.precoPromocional),
    oldCost: 0,
    newCost: values.custoUnitario === '' ? undefined : Number(values.custoUnitario),
  }
}

/** Registro mínimo usado da galeria (aceita RecordModel do PocketBase). */
export interface ExistingGalleryImage {
  id: string
  file?: string
  image_url?: string
  is_principal?: boolean
}

/**
 * Monta a galeria inicial do modo edição: capa do produto (photos[0]/image_url)
 * + fotos dos registros product_images, DEDUPLICADAS — quando a mesma foto está
 * gravada na capa E em product_images (mesmo arquivo/URL), entra UMA vez só,
 * com o selo PRINCIPAL apenas na capa real. Fotos distintas continuam todas.
 */
export function buildExistingGalleryFromProduct(
  product: Product,
  images: ExistingGalleryImage[],
): GalleryImageItem[] {
  // Chave de comparação: último segmento da URL, sem querystring
  const photoKey = (url: string): string => {
    const path = String(url || '').split('?')[0]
    const segments = path.split('/')
    return segments[segments.length - 1] || ''
  }

  const existing: GalleryImageItem[] = []
  const seen = new Set<string>()

  const mainPhotoUrl = getFileUrl('products', product.id, product.photos?.[0])
  if (mainPhotoUrl) {
    existing.push({ id: 'main-photo', previewUrl: mainPhotoUrl, isPrincipal: true })
    const key = photoKey(mainPhotoUrl)
    if (key) seen.add(key)
  } else if (product.image_url) {
    existing.push({
      id: 'main-photo-url',
      previewUrl: product.image_url,
      isPrincipal: true,
    })
    const key = photoKey(product.image_url)
    if (key) seen.add(key)
  }

  for (const img of images) {
    const url = getFileUrl('product_images', img.id, img.file) || img.image_url || ''
    if (!url) continue
    const key = photoKey(url)
    if (key && seen.has(key)) continue // mesma foto da capa: não duplica
    if (key) seen.add(key)
    existing.push({
      id: `pi-${img.id}`,
      previewUrl: url,
      isPrincipal: img.is_principal === true,
    })
  }

  // Exatamente UM selo PRINCIPAL: o da capa real (primeira foto da galeria).
  // Fotos distintas marcadas como principal em product_images perdem o selo.
  return existing.map((item, index) => ({ ...item, isPrincipal: index === 0 }))
}
