import { useEffect, useRef, useState } from 'react'
import { Product } from '@/types'
import { productCreationService } from '@/services/productCreationService'
import pb from '@/lib/pocketbase/client'
import {
  buildExistingGalleryFromProduct,
  buildProductFormValuesFromProduct,
  ExistingGalleryImage,
  ProductFormPreloaded,
} from '@/components/products/productFormModel'
import { AlertTriangle } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ProductForm, ProductFormHandle } from '@/components/products/ProductForm'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Edit3, Loader2, RefreshCw, X } from 'lucide-react'
// Diálogo de confirmação reutiliza o próprio Dialog com alias, para não
// conflitar com o Dialog principal do modal.
const ConfirmDialog = Dialog
const ConfirmDialogContent = DialogContent
const ConfirmDialogHeader = DialogHeader
const ConfirmDialogTitle = DialogTitle
const ConfirmDialogDescription = DialogDescription

interface ProductEditModalProps {
  product: Product | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess: (updated: Product) => void
}

/**
 * ProductEditModal — edição sobre o ProductForm compartilhado (mesmas 7 seções
 * do criar). Carrega os dados que não vivem no registro do produto (links de
 * categorias, galeria product_images, variações product_variations) e injeta
 * via `preloaded`. O salvamento é feito pelo próprio ProductForm em modo edit
 * (updateFullProduct — atualiza, nunca cria novo); aqui fica:
 *  - SKU E-commerce com botão "Regenerar" (gravada pelo updateFullProduct);
 *  - histórico de preços quando preço de venda/promo/custo mudar;
 *  - estoque NÃO é alterado aqui (gestão segue na página de Estoque).
 */
export function ProductEditModal({
  product,
  open,
  onOpenChange,
  onSuccess,
}: ProductEditModalProps) {
  const formRef = useRef<ProductFormHandle>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false)
  const [preloaded, setPreloaded] = useState<ProductFormPreloaded | null>(null)
  const [isLoadingMeta, setIsLoadingMeta] = useState(true)

  // SKU e-commerce com botão regenerar (v0.0.255) — exclusivo do editar
  const [skuValue, setSkuValue] = useState('')
  const [skuDirty, setSkuDirty] = useState(false)
  const [isRegeneratingSku, setIsRegeneratingSku] = useState(false)

  useEffect(() => {
    if (!open || !product) return
    let cancelled = false
    const load = async () => {
      setIsLoadingMeta(true)
      setPreloaded(null)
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
        console.warn('Erro ao carregar metadados na edição:', err)
      } finally {
        if (!cancelled) setIsLoadingMeta(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [open, product])

  useEffect(() => {
    if (open && product && !isLoadingMeta) {
      setSkuValue((product.sku_ecommerce || '').trim())
      setSkuDirty(false)
    }
  }, [open, product, isLoadingMeta])

  /**
   * Regenera a SKU e-commerce pela regra do servidor (tipo + metal + iniciais
   * do nome + numerador, com anti-duplicidade). Apenas PREENCHE o campo —
   * gravação acontece ao salvar o modal.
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
        'Edição manual no painel de produtos',
      )
    }
    onSuccess(updated)
    onOpenChange(false)
  }

  if (!product) return null

  const isSavingNow = () => formRef.current?.isSaving() || false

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
        {/* Botão X no topo direito para cancelar a edição (clique fora NÃO fecha) */}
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
            <DialogTitle className="font-serif text-xl text-[#2D2A26]">Editar Produto</DialogTitle>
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

        {isLoadingMeta ? (
          <div className="py-20 flex flex-col items-center justify-center text-[#6B655E] gap-2">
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
                  htmlFor="sku-ecommerce-edit"
                  className="text-xs font-semibold text-[#2D2A26] block"
                >
                  SKU (E-commerce)
                </label>
                <div className="flex gap-2">
                  <Input
                    id="sku-ecommerce-edit"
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
            estilos do rodapé do ProductCreateModal. Salvar só habilita quando
            o formulário carregou. */}
        <div className="p-6 border-t border-[#E5DFD5] bg-[#FDFBF7] sticky bottom-0 z-10 flex-col sm:flex-row gap-2 sm:gap-3 flex justify-end">
          <button
            type="button"
            onClick={() => {
              if (isSavingNow()) return
              if (formRef.current?.isDirty()) {
                setConfirmCancelOpen(true)
              } else {
                onOpenChange(false)
              }
            }}
            disabled={isSaving}
            className="h-11 px-6 font-medium rounded-md border border-[#E5DFD5] text-[#2D2A26] hover:bg-[#F3EAD8] transition-colors disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => formRef.current?.submit()}
            disabled={isSaving || isLoadingMeta}
            className="h-11 px-6 font-bold shadow-md rounded-md text-white bg-gradient-to-r from-[#7A5C2E] via-[#A88742] to-[#7A5C2E] hover:from-[#634924] hover:to-[#634924] transition-colors disabled:opacity-50"
          >
            {isSaving ? 'Salvando...' : 'Salvar'}
          </button>
        </div>

        {/* Confirmação de cancelamento com alterações não salvas */}
        <ConfirmDialog open={confirmCancelOpen} onOpenChange={setConfirmCancelOpen}>
          <ConfirmDialogContent className="max-w-sm bg-white border-[#E5DFD5]">
            <ConfirmDialogHeader>
              <ConfirmDialogTitle className="flex items-center gap-2 text-[#2D2A26] font-serif text-lg">
                <AlertTriangle className="h-5 w-5 text-[#C6A664]" />
                Descartar alterações?
              </ConfirmDialogTitle>
              <ConfirmDialogDescription className="text-sm text-[#6B655E]">
                Existem alterações não salvas neste produto. Se cancelar, elas serão perdidas.
              </ConfirmDialogDescription>
            </ConfirmDialogHeader>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmCancelOpen(false)}
                className="h-10 px-4 font-medium rounded-md border border-[#E5DFD5] text-[#2D2A26] hover:bg-[#F3EAD8] transition-colors"
              >
                Continuar editando
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmCancelOpen(false)
                  onOpenChange(false)
                }}
                className="h-10 px-4 font-semibold rounded-md text-white bg-[#B3261E] hover:bg-[#8C1D18] transition-colors"
              >
                Descartar
              </button>
            </div>
          </ConfirmDialogContent>
        </ConfirmDialog>
      </DialogContent>
    </Dialog>
  )
}
