import {
  productCreationService,
  CreateProductPayload,
  GalleryImageItem,
} from '@/services/productCreationService'
import { Product } from '@/types'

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
  return {
    ...emptyProductFormValues(),
    produtoId: product.produto_id || '',
    nomeProduto: product.nome_produto || product.description || '',
    marcaId: product.marca_id || '',
    fornecedor: (product as any).fornecedor || '',
    categoriaIds: [],
    description: product.description || '',
    custoUnitario: num(product.custo_unitario),
    precoVenda: num(product.selling_price),
    precoPromocional: num(product.preco_promocional),
    galleryImages: [],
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
  if (preloaded) {
    values.categoriaIds = preloaded.categoriaIds
    values.galleryImages = preloaded.galleryImages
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
