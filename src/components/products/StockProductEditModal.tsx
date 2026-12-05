import { useEffect, useRef, useState } from 'react'
import { Product, ResellerStockItem } from '@/types'
import { productCreationService } from '@/services/productCreationService'
import { productService } from '@/services/productService'
import { resellerStockService } from '@/services/resellerStockService'
import pb from '@/lib/pocketbase/client'
import { ProductForm, ProductFormHandle } from '@/components/products/ProductForm'
import {
  buildExistingGalleryFromProduct,
  buildProductFormValuesFromProduct,
  ExistingGalleryImage,
  ProductFormPreloaded,
} from '@/components/products/productFormModel'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Boxes, Edit3, Loader2, Lock, RefreshCw, X } from 'lucide-react'

interface StockProductEditModalProps {
  product: Product | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess: (updated: Product) => void
}

/**
 * StockProductEditModal — edição de produto aberta pela página /estoque sobre o
 * ProductForm compartilhado (sempre em MODO EDITAR — do estoque nunca se cria
 * produto). Pré-carrega categorias, galeria (fotos atuais/capa) e variações
 * igual ao ProductEditModal de /produtos e ainda mantém os extras exclusivos do
 * fluxo do estoque, visíveis ao redor do formulário:
 *  - painel "Onde está esta peça" (divisão físico x posse das revendedoras);
 *  - campo Observações (salvo junto, sem duplicar campos do ProductForm);
 *  - Estoque Inicial somente-leitura com cadeado.
 * O salvamento é do próprio ProductForm em modo edit (updateFullProduct —
 * atualiza, nunca cria); a edição a partir do estoque NÃO toca estoque físico.
 */
export default function StockProductEditModal({
  product,
  open,
  onOpenChange,
  onSuccess,
}: StockProductEditModalProps) {
  const formRef = useRef<ProductFormHandle>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [preloaded, setPreloaded] = useState<ProductFormPreloaded | null>(null)
  const [isLoadingMeta, setIsLoadingMeta] = useState(true)
  const [observations, setObservations] = useState('')

  // SKU e-commerce com botão regenerar (igual ao editar de /produtos)
  const [skuValue, setSkuValue] = useState('')
  const [skuDirty, setSkuDirty] = useState(false)
  const [isRegeneratingSku, setIsRegeneratingSku] = useState(false)

  // "Onde está esta peça": posse em revendedoras
  const [productResellerStock, setProductResellerStock] = useState<ResellerStockItem[]>([])
  const [loadingResellerStock, setLoadingResellerStock] = useState(false)

  useEffect(() => {
    if (!open || !product) return
    let cancelled = false
    setIsLoadingMeta(true)
    setPreloaded(null)
    setObservations(product.observations || '')
    setSkuValue((product.sku_ecommerce || '').trim())
    setSkuDirty(false)

    const load = async () => {
      try {
        const [links, images, variations] = await Promise.all([
          pb
            .collection('product_category_links')
            .getFullList({ filter: `product = "${product.id}"` })
            .catch(() => []),
          pb
            .collection('product_images')
            .getFullList({ filter: `product = "${product.id}"`, sort: 'sort_order' })
            .catch(() => []),
          pb
            .collection('product_variations')
            .getFullList({ filter: `product = "${product.id}"` })
            .catch(() => []),
        ])
        if (cancelled) return

        // Galeria existente: capa (photos[0]/image_url) + product_images,
        // DEDUPLICADAS — mesma foto nos dois lugares entra uma vez só, com
        // o selo PRINCIPAL apenas na capa real (v0.0.354).
        const existingGallery = buildExistingGalleryFromProduct(
          product,
          images as ExistingGalleryImage[],
        )

        const variationInputs = variations.map((v: any) => ({
          attributeName: Object.keys(v.attributes || {})[0] || 'variação',
          attributeValue: String(Object.values(v.attributes || {})[0] ?? ''),
          sku: v.sku || '',
          price: typeof v.price === 'number' ? v.price : 0,
          initialQuantity: typeof v.quantity === 'number' ? v.quantity : 0,
          imageUrl: v.image_url || '',
        }))

        setPreloaded({
          categoriaIds: links.map((l: any) => l.category),
          galleryImages: existingGallery,
          variations: variationInputs,
        })
      } catch (err) {
        console.warn('Erro ao carregar metadados na edição (estoque):', err)
      } finally {
        if (!cancelled) setIsLoadingMeta(false)
      }
    }
    load()

    // Estoque desta peça em posse de revendedoras (painel "Onde está esta peça")
    setLoadingResellerStock(true)
    resellerStockService
      .getStockByProduct(product.id)
      .then((items) => {
        if (!cancelled) setProductResellerStock(items)
      })
      .catch((err) => {
        console.error('Erro ao carregar estoque em revendedoras para o produto:', err)
        if (!cancelled) setProductResellerStock([])
      })
      .finally(() => {
        if (!cancelled) setLoadingResellerStock(false)
      })

    return () => {
      cancelled = true
    }
  }, [open, product])

  /**
   * Regenera a SKU e-commerce pela regra do servidor (tipo + metal + iniciais
   * do nome + numerador, com anti-duplicidade). Apenas PREENCHE o campo —
   * gravação acontece ao salvar o modal (updateFullProduct).
   */
  const handleRegenerateSku = async () => {
    if (!product || isRegeneratingSku) return
    const hints = productCreationService.deriveSkuHints(
      buildProductFormValuesFromProduct(product, preloaded).categoriaIds,
      productCreationService.categoriesCache,
    )
    if (!hints.tipo || !hints.metal) {
      toast.error('Selecione ao menos um Tipo e um Metal para gerar a SKU.')
      return
    }
    setIsRegeneratingSku(true)
    try {
      const res = await pb.send<{ sku: string; regra: string }>(
        '/backend/v1/products/regenerate-sku',
        {
          method: 'POST',
          body: JSON.stringify({
            productId: product.id,
            nome: product.nome_produto || product.description || '',
            tipo: hints.tipo,
            metal: hints.metal,
          }),
        },
      )
      if (res?.sku) {
        setSkuValue(res.sku)
        setSkuDirty(true)
        toast.success('SKU gerada: ' + res.sku)
      } else {
        toast.error('Não foi possível gerar a SKU (verifique Tipo/Metal/nome).')
      }
    } catch (err: any) {
      console.error(err)
      toast.error('Erro ao regenerar SKU: ' + (err?.message || ''))
    } finally {
      setIsRegeneratingSku(false)
    }
  }

  const handleSaved = async (updated: Product) => {
    if (!product) return
    // Histórico de preços quando preço de venda/promo/custo mudou
    const oldSell = product.selling_price || 0
    const newSell = updated.selling_price || 0
    const oldPromo = product.preco_promocional || 0
    const newPromo = updated.preco_promocional || 0
    const oldCost = product.custo_unitario || 0
    const newCost = updated.custo_unitario || 0
    const priceChanged =
      oldSell !== newSell || oldPromo !== newPromo || (newCost > 0 && oldCost !== newCost)
    if (priceChanged) {
      await productCreationService.recordPriceChange(
        product.id,
        oldSell,
        newSell,
        oldPromo,
        newPromo,
        oldCost,
        newCost,
        'Edição manual pelo Estoque',
      )
    }
    // Observações (extra do fluxo do estoque) — persistida junto, fora do ProductForm
    try {
      if ((observations || '') !== (product.observations || '')) {
        await productService.updateProduct(product.id, { observations } as Partial<Product>)
      }
    } catch (obsErr) {
      console.warn('Erro ao salvar observações (edição estoque):', obsErr)
    }
    onSuccess(updated)
    onOpenChange(false)
  }

  if (!product) return null

  const isSavingNow = () => formRef.current?.isSaving() || false

  const totalEmRevendedoras = productResellerStock.reduce(
    (acc, item) => acc + (item.quantity || 0),
    0,
  )
  const estoqueFisico = product.quantity ?? 0
  const estoqueInicialDisplay =
    typeof product.qtde_inicial === 'number' && !isNaN(product.qtde_inicial)
      ? product.qtde_inicial
      : estoqueFisico

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-2xl bg-white border-[#E5DFD5] max-h-[90vh] overflow-y-auto"
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => {
          // Esc cancela a edição explicitamente (clique fora NÃO fecha)
          e.preventDefault()
          if (!isSavingNow()) onOpenChange(false)
        }}
      >
        <button
          type="button"
          onClick={() => !isSavingNow() && onOpenChange(false)}
          disabled={isSavingNow()}
          aria-label="Cancelar edição do produto"
          title="Cancelar edição (Esc)"
          className="absolute right-3 top-3 z-20 h-9 w-9 rounded-full flex items-center justify-center text-[#6B655E] hover:text-[#2D2A26] hover:bg-[#F3EAD8] focus-visible:ring-2 focus-visible:ring-[#C6A664] focus-visible:outline-none transition-colors disabled:opacity-50"
        >
          <X className="h-5 w-5" />
        </button>
        <DialogHeader className="pr-12">
          <div className="flex items-center gap-2 text-[#7A5C2E]">
            <Edit3 className="h-5 w-5" />
            <DialogTitle className="font-serif text-xl text-[#2D2A26]">
              Editar Joia: {product.code}
            </DialogTitle>
          </div>
          <DialogDescription className="text-xs text-[#6B655E]">
            Código: <strong className="text-[#7A5C2E]">{product.sku_novo || product.code}</strong> •
            ID: {product.produto_id || product.id}
            {product.sku_ecommerce && (
              <>
                {' '}
                • SKU E-commerce:{' '}
                <strong className="text-[#7A5C2E]">{product.sku_ecommerce}</strong>
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        {/* ===== Extras exclusivos do fluxo do /estoque (ao redor do ProductForm) ===== */}
        <div className="space-y-3">
          {/* Painel de Localização e Divisão do Estoque (Onde a peça está) */}
          <div className="p-3.5 rounded-xl bg-gradient-to-br from-[#FDFBF7] to-[#F3EAD8]/40 border border-[#C6A664]/40 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="p-1 rounded-md bg-[#7A5C2E]/10 text-[#7A5C2E]">
                  <Boxes className="h-4 w-4" />
                </span>
                <h4 className="text-xs font-bold uppercase tracking-wider text-[#7A5C2E]">
                  Onde esta peça está (Divisão do Estoque)
                </h4>
              </div>
              <span className="text-[11px] text-[#6B655E]">
                Estoque Físico:{' '}
                <strong className="text-[#2D2A26] font-mono">{estoqueFisico}</strong>
              </span>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {/* 1. Estoque Físico */}
                <div className="p-2.5 rounded-lg bg-white border border-[#2E7D4F]/30 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#2E7D4F] block">
                    Estoque Físico
                  </span>
                  <div className="flex items-baseline justify-between mt-1">
                    <span className="font-serif text-lg font-bold text-[#2E7D4F]">
                      {estoqueFisico}
                    </span>
                    <span className="text-[10px] text-[#2E7D4F] font-medium">
                      Intocado pela edição
                    </span>
                  </div>
                </div>

                {/* 2. Com Revendedoras */}
                <div className="p-2.5 rounded-lg bg-white border border-[#7A5C2E]/30 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#7A5C2E] block">
                    Com Revendedoras
                  </span>
                  <div className="flex items-baseline justify-between mt-1">
                    <span className="font-serif text-lg font-bold text-[#7A5C2E]">
                      {loadingResellerStock ? '...' : totalEmRevendedoras}
                    </span>
                    <span className="text-[10px] text-[#7A5C2E] font-medium">
                      {productResellerStock.length}{' '}
                      {productResellerStock.length === 1 ? 'revendedora' : 'revendedoras'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Lista nominal de Revendedoras com esta peça */}
              <div className="pt-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#7A5C2E] block mb-1">
                  Detalhamento por Revendedora:
                </span>
                {loadingResellerStock ? (
                  <p className="text-xs text-[#6B655E] italic">Carregando revendedoras...</p>
                ) : productResellerStock.length === 0 ? (
                  <p className="text-xs text-[#6B655E] italic bg-white/70 p-2 rounded-md border border-[#E5DFD5]">
                    Nenhuma revendedora possui esta peça em posse no momento.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto p-1 bg-white/70 rounded-md border border-[#E5DFD5]">
                    {productResellerStock.map((it) => (
                      <div
                        key={it.id}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#FDFBF7] border border-[#E5DFD5] text-xs"
                      >
                        <span className="font-medium text-[#2D2A26]">
                          {it.expand?.reseller?.name || 'Revendedora'}
                        </span>
                        <Badge
                          variant="outline"
                          className="border-[#7A5C2E] text-[#7A5C2E] bg-[#7A5C2E]/10 font-bold text-[10px] px-1.5 py-0"
                        >
                          {it.quantity} unid.
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Estoque Inicial somente-leitura com cadeado + Observações */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs font-semibold text-[#2D2A26]">Estoque Inicial</Label>
              <div className="flex gap-1.5 mt-1">
                <Input
                  value={String(estoqueInicialDisplay)}
                  readOnly
                  disabled
                  inputMode="numeric"
                  title="Somente leitura: quantidade inicial registrada no cadastro (o estoque físico não é alterado por esta edição)"
                  className="font-bold border-[#C6A664]/60 text-[#2D2A26] disabled:bg-[#F3EAD8]/60 disabled:text-[#6B655E]"
                />
                <span
                  className="shrink-0 inline-flex items-center justify-center h-10 w-10 rounded-md border border-[#C6A664] text-[#7A5C2E] bg-[#F3EAD8]/60"
                  title="Bloqueado: o Estoque Inicial não é editável pelo estoque"
                  aria-hidden="true"
                >
                  <Lock className="h-4 w-4" />
                </span>
              </div>
              <span className="text-[10px] text-[#8C8275] block mt-0.5">
                Somente leitura — a edição a partir do estoque não altera estoque físico nem
                entrada.
              </span>
            </div>
            <div>
              <Label htmlFor="stock-edit-observations" className="text-xs font-semibold">
                Observações
              </Label>
              <Input
                id="stock-edit-observations"
                value={observations}
                onChange={(e) => setObservations(e.target.value)}
                placeholder="Observações internas da peça..."
                className="mt-1"
              />
            </div>
          </div>
        </div>

        {isLoadingMeta ? (
          <div className="py-16 flex flex-col items-center justify-center text-[#6B655E] gap-2">
            <Loader2 className="h-7 w-7 animate-spin text-[#C6A664]" />
            <span className="text-sm font-medium">Preparando formulário...</span>
          </div>
        ) : (
          <ProductForm
            ref={formRef}
            mode="edit"
            initialProduct={product}
            preloaded={preloaded}
            onSaved={handleSaved}
            onCancel={() => onOpenChange(false)}
            onSavingChange={setIsSaving}
            editSkuEcommerce={skuDirty ? skuValue : null}
            skuSlot={
              <div className="px-6 space-y-1">
                <label
                  htmlFor="sku-ecommerce-stock-edit"
                  className="text-xs font-semibold text-[#2D2A26] block"
                >
                  SKU (E-commerce)
                </label>
                <div className="flex gap-2">
                  <Input
                    id="sku-ecommerce-stock-edit"
                    value={skuValue}
                    onChange={(e) => {
                      setSkuValue(e.target.value)
                      setSkuDirty(true)
                    }}
                    placeholder="Gerada pela regra: tipo + metal + iniciais do nome"
                    className="h-10 text-xs font-mono font-semibold flex-1"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isRegeneratingSku || isSavingNow()}
                    onClick={handleRegenerateSku}
                    title="Regenerar SKU pela regra (tipo + metal + iniciais do nome + numerador)"
                    className="h-10 px-3 border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] font-semibold text-xs flex items-center gap-1.5"
                  >
                    {isRegeneratingSku ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <RefreshCw className="h-4 w-4" />
                    )}
                    Regenerar
                  </Button>
                </div>
                <span className="text-[10px] text-[#8C8275] block">
                  Regenera pela regra (2 letras do tipo + 2 do metal + iniciais do nome +
                  numerador), evitando duplicidade. Gravado ao salvar.
                </span>
              </div>
            }
          />
        )}

        {/* Rodapé com Cancelar/Salvar (fora do <form>, aciona via ref) — mesmos
            estilos do rodapé do ProductCreateModal. */}
        <div className="p-6 border-t border-[#E5DFD5] bg-[#FDFBF7] sticky bottom-0 z-10 flex-col sm:flex-row gap-2 sm:gap-3 flex justify-end">
          <button
            type="button"
            onClick={() => !isSavingNow() && onOpenChange(false)}
            disabled={isSavingNow()}
            className="h-11 px-6 font-medium rounded-md border border-[#E5DFD5] text-[#2D2A26] hover:bg-[#F3EAD8] transition-colors disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => formRef.current?.submit()}
            disabled={isSavingNow() || isLoadingMeta}
            className="h-11 px-6 font-bold shadow-md rounded-md text-white bg-gradient-to-r from-[#7A5C2E] via-[#A88742] to-[#7A5C2E] hover:from-[#634924] hover:to-[#634924] transition-colors disabled:opacity-50"
          >
            {isSavingNow() ? 'Salvando...' : 'Salvar'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
