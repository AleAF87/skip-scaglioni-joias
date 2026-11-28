import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ScanBarcode,
  RefreshCw,
  AlertTriangle,
  Camera,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { toast } from 'sonner'
import { pb } from '@/lib/pocketbase/client'
import { useAuth } from '@/contexts/AuthContext'
import { formatCurrency } from '@/lib/formatters'
import { getProductVariationBadge } from '@/types/labelContent'
import { resellerStockService } from '@/services/resellerStockService'
import { BarcodeScannerModal } from '@/components/pos/BarcodeScannerModal'
import type { Product } from '@/types'

// Página 100% de CONSULTA: nenhuma leitura movimenta estoque.

interface ResolverProduct {
  id: string
  photos?: string[]
  produto_id?: string
  code: string
  variacao?: string
  codigo_barras?: string
  codigo_barras_tecson?: string
  nome_produto?: string
  description?: string
  selling_price: number
  custo_unitario?: number
  quantity: number
  qtde_inicial?: number
  status?: string
  image_url?: string
  fornecedor?: string
  selected_variation_sku?: string
  selected_variation_id?: string
  selected_variation?: {
    id: string
    sku?: string
    attributes?: Record<string, unknown>
    quantity?: number
    price?: number
  } | null
}

interface ResolverVariation {
  id: string
  variation_id?: string
  code: string
  variacao: string
  selling_price?: number
  quantity?: number
  codigo_barras?: string
}

type ResolverResponse = {
  matched: boolean
  ambiguous?: boolean
  reason?: string
  message?: string
  product?: ResolverProduct
  code?: string
  variations?: ResolverVariation[]
}

type CategoryInfo = { name: string; isPrincipal: boolean }

const PLACEHOLDER_PHOTO = 'https://img.usecurling.com/p/800/600?q=jewelry%20necklace'

const buildPhotoList = (product: ResolverProduct): string[] => {
  const urls: string[] = []
  if (product.image_url) urls.push(product.image_url)
  for (const f of product.photos || []) {
    if (!f) continue
    const url = pb.files.getURL({ collectionName: 'products', id: product.id } as any, f, {
      thumb: '900x900',
    })
    urls.push(url)
  }
  return Array.from(new Set(urls.filter(Boolean)))
}

export default function ProductLookupPage() {
  const { user, isReseller } = useAuth()

  const [scannerOpen, setScannerOpen] = useState(true)
  const [loading, setLoading] = useState(false)
  const [notFoundCode, setNotFoundCode] = useState<string | null>(null)
  const [errorCode, setErrorCode] = useState<string | null>(null)

  // Resultado da última leitura bem-sucedida (operador/admin)
  const [fullProduct, setFullProduct] = useState<Product | null>(null)
  const [resolvedSelection, setResolvedSelection] = useState<ResolverProduct | null>(null)
  const [categories, setCategories] = useState<CategoryInfo[]>([])
  const [variations, setVariations] = useState<
    Array<{ id: string; sku: string; label: string; quantity: number; price?: number }>
  >([])
  const [resellerTotalQty, setResellerTotalQty] = useState<number | null>(null)

  // Visão revendedor
  const [resellerProduct, setResellerProduct] = useState<ResolverProduct | null>(null)
  const [resellerCategories, setResellerCategories] = useState<CategoryInfo[]>([])
  const [ownStockQty, setOwnStockQty] = useState<number | null>(null)

  // Ambiguidade (código com várias variações)
  const [ambiguity, setAmbiguity] = useState<{
    code: string
    message: string
    variations: ResolverVariation[]
  } | null>(null)

  const [photoIndex, setPhotoIndex] = useState(0)
  const [manualCode, setManualCode] = useState('')

  const photos = useMemo(
    () =>
      resellerProduct
        ? buildPhotoList(resellerProduct)
        : fullProduct
          ? buildPhotoList(resolvedSelection || (fullProduct as unknown as ResolverProduct))
          : [],
    [resellerProduct, fullProduct, resolvedSelection],
  )
  const displayPhoto =
    photos.length > 0 ? photos[Math.min(photoIndex, photos.length - 1)] : PLACEHOLDER_PHOTO

  const resetResult = useCallback(() => {
    setFullProduct(null)
    setResolvedSelection(null)
    setCategories([])
    setVariations([])
    setResellerTotalQty(null)
    setResellerProduct(null)
    setResellerCategories([])
    setOwnStockQty(null)
    setAmbiguity(null)
    setNotFoundCode(null)
    setErrorCode(null)
    setPhotoIndex(0)
  }, [])

  const loadCategoryNames = useCallback(async (productId: string): Promise<CategoryInfo[]> => {
    try {
      const links = await pb.collection('product_category_links').getFullList<any>({
        filter: `product = '${productId}'`,
        expand: 'category',
      })
      return links
        .map((l: any) => ({
          name: l?.expand?.category?.name || '',
          isPrincipal: !!l.is_principal,
        }))
        .filter((c: CategoryInfo) => c.name)
    } catch {
      return []
    }
  }, [])

  const loadOwnResellerStock = useCallback(
    async (productId: string, variationSku?: string): Promise<number | null> => {
      try {
        const profile = await pb
          .collection('resellers')
          .getFirstListItem<any>(`user = '${user?.id || ''}'`)
        if (!profile?.id) return null
        const items = await pb.collection('reseller_stock_items').getFullList<any>({
          filter: `reseller = '${profile.id}' && product = '${productId}'`,
        })
        const hasVariationField = items.some((it: any) => it.variation_sku || it.variation_id)
        if (variationSku && hasVariationField) {
          const matching = items.filter((it: any) => (it.variation_sku || '') === variationSku)
          if (matching.length > 0) {
            return matching.reduce((acc: number, it: any) => acc + (it.quantity || 0), 0)
          }
        }
        return items.reduce((acc: number, it: any) => acc + (it.quantity || 0), 0)
      } catch {
        return null
      }
    },
    [user?.id],
  )

  const resolveCode = useCallback(async (rawCode: string): Promise<ResolverResponse> => {
    return pb.send<ResolverResponse>('/backend/v1/products/resolve-barcode', {
      method: 'POST',
      body: JSON.stringify({ query: rawCode }),
    })
  }, [])

  const applyResolved = useCallback(
    async (code: string, result: ResolverResponse, fromVariationClick = false) => {
      if (result.ambiguous && result.variations && result.variations.length > 0) {
        if (fromVariationClick) {
          toast.error('Variação não encontrada. Tente outra leitura.')
          return
        }
        setAmbiguity({
          code: result.code || code,
          message: result.message || 'Este código possui variações cadastradas.',
          variations: result.variations,
        })
        return
      }
      if (!result.matched || !result.product) {
        setNotFoundCode(code)
        toast.error(result.message || `Produto não encontrado para o código ${code}`)
        return
      }

      const product = result.product
      if (isReseller) {
        // VISÃO REVENDEDOR: apenas foto, categoria, nome, preço e estoque dele
        const [cats, ownQty] = await Promise.all([
          loadCategoryNames(product.id),
          loadOwnResellerStock(product.id, product.selected_variation_sku),
        ])
        setResellerCategories(cats)
        setOwnStockQty(ownQty)
        setResellerProduct(product)
      } else {
        // VISÃO OPERADOR/ADMIN: dados completos
        let record: Product | null = null
        try {
          record = await pb.collection('products').getOne<Product>(product.id, {
            expand: 'type,material,size',
          })
        } catch {
          record = null
        }
        const [cats, vars, resellerQty] = await Promise.all([
          loadCategoryNames(product.id),
          (async () => {
            try {
              const list = await pb.collection('product_variations').getFullList<any>({
                filter: `product = '${product.id}'`,
                sort: 'sku',
              })
              return list.map((v: any) => {
                const attrs = v.attributes || {}
                const label =
                  Object.keys(attrs)
                    .map((k) => `${k} ${attrs[k]}`)
                    .join(' / ') || v.sku
                return {
                  id: v.id,
                  sku: v.sku || '',
                  label,
                  quantity: v.quantity || 0,
                  price: v.price,
                }
              })
            } catch {
              return []
            }
          })(),
          (async () => {
            try {
              const stock = await resellerStockService.getStockByProduct(product.id)
              return stock.reduce((acc, it) => acc + (it.quantity || 0), 0)
            } catch {
              return null
            }
          })(),
        ])
        setCategories(cats)
        setVariations(vars)
        setResellerTotalQty(resellerQty)
        setFullProduct(record)
        setResolvedSelection(product)
      }
      setPhotoIndex(0)
    },
    [isReseller, loadCategoryNames, loadOwnResellerStock],
  )

  const handleCode = useCallback(
    async (rawCode: string): Promise<boolean> => {
      const code = (rawCode || '').trim()
      if (!code) return false
      resetResult()
      setLoading(true)
      try {
        const result = await resolveCode(code)
        setScannerOpen(false)
        await applyResolved(code, result)
        return result.matched
      } catch (err: any) {
        setScannerOpen(false)
        setErrorCode(code)
        toast.error(err?.message || 'Falha ao consultar o produto.')
        return false
      } finally {
        setLoading(false)
      }
    },
    [applyResolved, resetResult, resolveCode],
  )

  // Leitor USB: acumula caracteres digitados rapidamente em qualquer ponto da página
  const usbBufferRef = useRef('')
  const usbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const tag = target?.tagName?.toUpperCase()
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.key === 'Enter') {
        const code = usbBufferRef.current.trim()
        usbBufferRef.current = ''
        if (code.length >= 3) {
          e.preventDefault()
          handleCode(code)
        }
        return
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        usbBufferRef.current += e.key
        if (usbTimerRef.current) clearTimeout(usbTimerRef.current)
        usbTimerRef.current = setTimeout(() => {
          usbBufferRef.current = ''
        }, 120)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (usbTimerRef.current) clearTimeout(usbTimerRef.current)
    }
  }, [handleCode])

  const displayName =
    resellerProduct?.nome_produto ||
    resellerProduct?.description ||
    fullProduct?.nome_produto ||
    fullProduct?.description ||
    ''

  const currentVariationLabel =
    resolvedSelection?.variacao && resolvedSelection.variacao !== fullProduct?.variacao
      ? resolvedSelection.variacao
      : fullProduct?.variacao || ''

  const principalCategory =
    (isReseller ? resellerCategories : categories).find((c) => c.isPrincipal) ||
    (isReseller ? resellerCategories : categories)[0]

  return (
    <div className="max-w-3xl mx-auto space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#2D2A26] flex items-center gap-2">
            <ScanBarcode className="h-5 w-5 text-[#7A5C2E]" />
            Consulta Produto
          </h1>
          <p className="text-sm text-[#6B655E]">
            {isReseller
              ? 'Consulte seus produtos pelo código de barras.'
              : 'Consulta por código de barras — somente leitura, não movimenta estoque.'}
          </p>
        </div>
        <Button type="button" onClick={() => setScannerOpen(true)} className="shrink-0">
          <Camera className="h-4 w-4 mr-1.5" />
          Escanear outro
        </Button>
      </div>

      {/* Digitação manual + Enter (também captura o leitor USB com foco no campo) */}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const code = manualCode.trim()
          if (code) {
            handleCode(code)
            setManualCode('')
          }
        }}
        className="flex gap-2"
      >
        <label htmlFor="consulta-codigo" className="sr-only">
          Código do produto
        </label>
        <Input
          id="consulta-codigo"
          value={manualCode}
          onChange={(e) => setManualCode(e.target.value)}
          placeholder="Digite ou bipe o código (ex.: 1106 ou 1106 V1)"
          className="bg-white"
          autoComplete="off"
        />
        <Button type="submit" disabled={loading} className="shrink-0">
          <ScanBarcode className="h-4 w-4 mr-1.5" />
          Consultar
        </Button>
      </form>

      {loading && (
        <Card>
          <CardContent className="py-10 text-center text-sm text-[#6B655E]">
            Consultando produto…
          </CardContent>
        </Card>
      )}

      {/* Ambiguidade: código com várias variações */}
      {ambiguity && !loading && (
        <Card>
          <CardContent className="py-5 space-y-3">
            <p className="text-sm font-medium text-[#2D2A26]">{ambiguity.message}</p>
            <ul className="space-y-1.5">
              {ambiguity.variations.map((v, i) => (
                <li key={`${v.id}-${v.variation_id || v.variacao || i}`}>
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full justify-start"
                    onClick={() =>
                      handleCode(`${v.codigo_barras || `${v.code} ${v.variacao}`}`.trim())
                    }
                  >
                    <span className="font-mono mr-2">
                      {v.codigo_barras || `${v.code} ${v.variacao}`}
                    </span>
                    {v.selling_price != null && (
                      <span className="ml-auto text-xs text-[#6B655E]">
                        {formatCurrency(v.selling_price)}
                      </span>
                    )}
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {/* Produto não encontrado */}
      {!loading && !ambiguity && (notFoundCode || errorCode) && (
        <Card className="border-[#E5B4A8]">
          <CardContent className="py-8 text-center space-y-3">
            <AlertTriangle className="h-8 w-8 text-[#B3261E] mx-auto" />
            <p className="font-semibold text-[#2D2A26]">Produto não encontrado</p>
            <p className="text-sm text-[#6B655E]">
              Nenhum produto corresponde ao código lido:{' '}
              <span className="font-mono font-semibold text-[#2D2A26]">
                {notFoundCode || errorCode}
              </span>
            </p>
            <Button type="button" onClick={() => setScannerOpen(true)}>
              <RefreshCw className="h-4 w-4 mr-1.5" />
              Tentar de novo
            </Button>
          </CardContent>
        </Card>
      )}

      {/* RESULTADO — VISÃO REVENDEDOR: foto, categoria, nome, preço e estoque dele */}
      {!loading && !ambiguity && isReseller && resellerProduct && (
        <Card>
          <CardContent className="p-0 overflow-hidden rounded-lg">
            <div className="relative bg-[#F3EAD8]">
              <img
                src={displayPhoto}
                alt={displayName || 'Foto do produto'}
                width={800}
                height={600}
                className="w-full aspect-4/3 object-contain"
              />
              {photos.length > 1 && (
                <>
                  <button
                    type="button"
                    aria-label="Foto anterior"
                    onClick={() => setPhotoIndex((i) => (i - 1 + photos.length) % photos.length)}
                    className="absolute left-2 top-1/2 -translate-y-1/2 h-9 w-9 rounded-full bg-white/90 border border-[#E5DFD5] flex items-center justify-center text-[#7A5C2E] hover:bg-white"
                  >
                    <ChevronLeft className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Próxima foto"
                    onClick={() => setPhotoIndex((i) => (i + 1) % photos.length)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 h-9 w-9 rounded-full bg-white/90 border border-[#E5DFD5] flex items-center justify-center text-[#7A5C2E] hover:bg-white"
                  >
                    <ChevronRight className="h-5 w-5" />
                  </button>
                  <span className="absolute bottom-2 right-2 text-xs bg-black/60 text-white rounded-full px-2 py-0.5">
                    {photoIndex + 1}/{photos.length}
                  </span>
                </>
              )}
            </div>
            <div className="p-4 space-y-3">
              {principalCategory && (
                <Badge variant="outline" className="border-[#C6A664] text-[#7A5C2E]">
                  {principalCategory.name}
                </Badge>
              )}
              <h2 className="text-lg font-bold text-[#2D2A26]">{displayName}</h2>
              <p className="text-2xl font-bold text-[#7A5C2E]">
                {formatCurrency(resellerProduct.selling_price || 0)}
              </p>
              <div className="border-t border-[#F3EAD8] pt-3">
                <p className="text-sm text-[#6B655E]">Seu estoque desta peça</p>
                <p className="text-xl font-bold text-[#2D2A26]">
                  {ownStockQty != null ? `${ownStockQty} un` : 'Indisponível'}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* RESULTADO — VISÃO OPERADOR/ADMIN: todos os dados */}
      {!loading && !ambiguity && !isReseller && fullProduct && (
        <Card>
          <CardContent className="p-0 overflow-hidden rounded-lg">
            <div className="relative bg-[#F3EAD8]">
              <img
                src={displayPhoto}
                alt={displayName || 'Foto do produto'}
                width={800}
                height={600}
                className="w-full aspect-4/3 object-contain"
              />
              {photos.length > 1 && (
                <>
                  <button
                    type="button"
                    aria-label="Foto anterior"
                    onClick={() => setPhotoIndex((i) => (i - 1 + photos.length) % photos.length)}
                    className="absolute left-2 top-1/2 -translate-y-1/2 h-9 w-9 rounded-full bg-white/90 border border-[#E5DFD5] flex items-center justify-center text-[#7A5C2E] hover:bg-white"
                  >
                    <ChevronLeft className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Próxima foto"
                    onClick={() => setPhotoIndex((i) => (i + 1) % photos.length)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 h-9 w-9 rounded-full bg-white/90 border border-[#E5DFD5] flex items-center justify-center text-[#7A5C2E] hover:bg-white"
                  >
                    <ChevronRight className="h-5 w-5" />
                  </button>
                  <span className="absolute bottom-2 right-2 text-xs bg-black/60 text-white rounded-full px-2 py-0.5">
                    {photoIndex + 1}/{photos.length}
                  </span>
                </>
              )}
            </div>
            <div className="p-4 space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                {principalCategory && (
                  <Badge variant="outline" className="border-[#C6A664] text-[#7A5C2E]">
                    {principalCategory.name}
                  </Badge>
                )}
                {currentVariationLabel && (
                  <Badge className="bg-[#F3EAD8] text-[#7A5C2E]">
                    {getProductVariationBadge(currentVariationLabel)}
                  </Badge>
                )}
                <Badge variant="outline" className="border-[#E5DFD5] text-[#6B655E]">
                  {fullProduct.status === 'available' ? 'Disponível' : 'Indisponível'}
                </Badge>
              </div>

              <h2 className="text-lg font-bold text-[#2D2A26]">{displayName}</h2>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
                <div>
                  <dt className="text-[#6B655E]">Código</dt>
                  <dd className="font-mono font-semibold text-[#2D2A26]">
                    {fullProduct.code}
                    {currentVariationLabel ? ` ${currentVariationLabel}` : ''}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6B655E]">Código de Barras</dt>
                  <dd className="font-mono font-semibold text-[#2D2A26]">
                    {resolvedSelection?.codigo_barras || fullProduct.codigo_barras || '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6B655E]">SKU</dt>
                  <dd className="font-semibold text-[#2D2A26]">
                    {resolvedSelection?.selected_variation_sku ||
                      fullProduct.produto_id ||
                      fullProduct.sku_novo ||
                      '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6B655E]">Descrição</dt>
                  <dd className="font-semibold text-[#2D2A26]">{fullProduct.description || '—'}</dd>
                </div>
                <div>
                  <dt className="text-[#6B655E]">Tipo</dt>
                  <dd className="font-semibold text-[#2D2A26]">
                    {fullProduct.expand?.type?.name || '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6B655E]">Material</dt>
                  <dd className="font-semibold text-[#2D2A26]">
                    {fullProduct.expand?.material?.name || '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6B655E]">Tamanho</dt>
                  <dd className="font-semibold text-[#2D2A26]">
                    {fullProduct.expand?.size?.name || '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6B655E]">Público</dt>
                  <dd className="font-semibold text-[#2D2A26] capitalize">
                    {fullProduct.target_audience || '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6B655E]">Preço de Venda</dt>
                  <dd className="text-lg font-bold text-[#7A5C2E]">
                    {formatCurrency(
                      resolvedSelection?.selling_price ?? fullProduct.selling_price ?? 0,
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6B655E]">Valor Investido</dt>
                  <dd className="font-semibold text-[#2D2A26]">
                    {formatCurrency(fullProduct.custo_unitario ?? fullProduct.invested_value ?? 0)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6B655E]">Quantidade (Estoque Físico)</dt>
                  <dd className="font-semibold text-[#2D2A26]">
                    {resolvedSelection?.selected_variation
                      ? `${resolvedSelection.selected_variation.quantity ?? 0} un (variação)`
                      : `${fullProduct.quantity ?? 0} un`}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6B655E]">Com Revendedoras</dt>
                  <dd className="font-semibold text-[#2D2A26]">
                    {resellerTotalQty != null ? `${resellerTotalQty} un` : '—'}
                  </dd>
                </div>
              </dl>

              {fullProduct.observations && (
                <div>
                  <p className="text-[#6B655E] text-sm">Observações</p>
                  <p className="text-sm text-[#2D2A26] whitespace-pre-wrap">
                    {fullProduct.observations}
                  </p>
                </div>
              )}

              {variations.length > 0 && (
                <div>
                  <p className="text-[#6B655E] text-sm mb-1.5">Variações cadastradas</p>
                  <ul className="space-y-1">
                    {variations.map((v) => (
                      <li
                        key={v.id}
                        className="flex items-center justify-between text-sm border border-[#F3EAD8] rounded-lg px-3 py-1.5"
                      >
                        <button
                          type="button"
                          className="text-left font-medium text-[#7A5C2E] hover:underline focus-visible:outline-2 focus-visible:outline-[#7A5C2E]"
                          onClick={() => handleCode(`${fullProduct.code} ${v.label}`.trim())}
                        >
                          {v.label}
                          <span className="ml-2 font-mono text-xs text-[#6B655E]">{v.sku}</span>
                        </button>
                        <span className="text-xs text-[#6B655E]">
                          {v.quantity} un{v.price != null ? ` · ${formatCurrency(v.price)}` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Leitor por câmera: abre automaticamente ao entrar na página */}
      <BarcodeScannerModal
        isOpen={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScan={(code) => handleCode(code)}
        originTitle="Consulta Produto"
      />
    </div>
  )
}
