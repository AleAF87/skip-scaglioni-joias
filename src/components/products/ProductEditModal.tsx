import React, { useEffect, useRef, useState } from 'react'
import { Product } from '@/types'
import { Product, Brand, ProductCategory } from '@/types'
import { productCreationService } from '@/services/productCreationService'
import { productService } from '@/services/productService'
import { ProductForm, ProductFormHandle } from '@/components/products/ProductForm'
import {
  buildProductFormValuesFromProduct,
  ProductFormPreloaded,
} from '@/components/products/productFormModel'
import { GalleryImageItem } from '@/services/productCreationService'
import { ProductVariationInput } from '@/services/productCreationService'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Edit3, Loader2, RefreshCw, X } from 'lucide-react'

interface ProductEditModalProps {
  product: Product | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess: (updated: Product) => void
}

/**
 * ProductEditModal — casco de edição que renderiza o ProductForm compartilhado
 * (mesmas 7 seções do criar: Identificação, Valores, Imagens e Medidas com
 * galeria + câmera, Estoque, E-commerce, Variações + rodapé com Salvar).
 *
 * Extras exclusivos do editar (mantidos aqui):
 *  - SKU E-commerce com botão "Regenerar" (v0.0.255);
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
  const [brands, setBrands] = useState<Brand[]>([])
  const [categories, setCategories] = useState<ProductCategory[]>([])
  const [preloaded, setPreloaded] = useState<ProductFormPreloaded | null>(null)
  const [isLoadingMeta, setIsLoadingMeta] = useState(true)

  // SKU e-commerce com botão regenerar (v0.0.255) — exclusivo do editar
  const [skuValue, setSkuValue] = useState('')
  const [skuDirty, setSkuDirty] = useState(false)
  const [isRegeneratingSku, setIsRegeneratingSke] = useState(false)

  useEffect(() => {
    if (!open || !product) return
    let cancelled = false
    const load = async () => {
      setIsLoadingMeta(true)
      try {
        const [brandList, catList, links] = await Promise.all([
          productCreationService.getBrands(),
          productCreationService.getCategories(),
          productService.getProductCategoryLinks(product.id).catch(() => []),
        ])
        if (cancelled) return
        setBrands(brandList)
        setCategories(catList)
        setPreloaded({
          categoriaIds: links.map((l) => l.category),
          galleryImages: [] as GalleryImageItem[],
          variations: [] as ProductVariationInput[],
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
  const handleRegenerateSku = async (categoriaIds: string[], nomeProduto: string) => {
    if (!product || isRegeneratingSku) return
    const hints = productCreationService.deriveSkuHints(categoriaIds, categories)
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
            nome: nomeProduto.trim() || product.description || '',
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
          <>
            {/* SKU E-commerce (exclusivo do editar, v0.0.255) */}
            <div className="px-6">
              <label
                htmlFor="sku-ecommerce-edit"
                className="text-xs font-semibold text-[#2D2A26] block mb-1"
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
              <span className="text-[10px] text-[#8C8275]">
                Regenera pela regra (2 letras do tipo + 2 do metal + iniciais do nome + numerador),
                evitando duplicidade. Gravado ao salvar.
              </span>
            </div>

            {/* Formulário compartilhado: mesmas 7 seções do criar */}
            <ProductForm
              ref={formRef}
              mode="edit"
              initialProduct={product}
              preloaded={preloaded}
              onSaved={handleSaved}
              onCancel={() => onOpenChange(false)}
              onSavingChange={setIsSaving}
              skuSlot={
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* placeholder p/ compatibilidade */}
                </div>
              }
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
