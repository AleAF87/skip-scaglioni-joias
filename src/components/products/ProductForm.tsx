import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import {
  productCreationService,
  CreateProductPayload,
  GalleryImageItem,
  ProductVariationInput,
} from '@/services/productCreationService'
import { Brand, Reseller, ProductCategory, Product } from '@/types'
import { toast } from 'sonner'
import {
  AlertCircle,
  Boxes,
  Check,
  DollarSign,
  Globe,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  Plus,
  Tag,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { GalleryManager } from './GalleryManager'
import { VariationsManager } from './VariationsManager'
import {
  ProductFormValues,
  emptyProductFormValues,
  buildProductFormValuesFromProduct,
  buildCreatePayloadFromValues,
  buildPriceHistoryInput,
  ProductFormPreloaded,
} from './productFormModel'
import { ProductFormIdentificacaoSection } from './ProductFormIdentificacao'
import { ProductFormValoresSection } from './ProductFormValores'

export type { ProductFormValues }

export interface ProductFormHandle {
  /** Dispara a validação + submissão do formulário (usado pelo botão do modal host). */
  submit: () => void
  /** true enquanto o salvamento está em andamento. */
  isSaving: () => boolean
  /** true quando o usuário alterou algo desde a carga inicial (para confirmar cancelamento). */
  isDirty: () => boolean
}

interface ProductFormProps {
  /** 'create' gera produto_id e usa defaults; 'edit' preenche a partir de `initialProduct`. */
  mode: 'create' | 'edit'
  /** Produto para modo edição (opcional no create). */
  initialProduct?: Product | null
  /** Callbacks do host */
  onSaved: (product: Product) => void
  onCancel: () => void
  /** Props de comportamento (uso futuro nos modais host): */
  showStockWherePanel?: boolean
  lockInitialStock?: boolean
  /** Avisa o host quando o salvamento começa/termina (desabilita botões). */
  onSavingChange?: (saving: boolean) => void
  /** Modo edição: dados que não vivem no registro do produto (links, galeria, variações). */
  preloaded?: ProductFormPreloaded | null
  /**
   * Modo edição: slot para a SKU E-commerce (campo + botão Regenerar), renderizado
   * dentro da Seção 1 pelo modal host. Não afeta o modo create.
   */
  skuSlot?: React.ReactNode
  /**
   * Modo edição: SKU E-commerce a gravar ao salvar (preenchida/regenerada pelo host).
   * Vazio/nulo = não altera a SKU existente do produto.
   */
  editSkuEcommerce?: string | null
}

/**
 * ProductForm — formulário compartilhado de produto (7 seções, idêntico ao
 * ProductCreateModal original):
 *   1. Identificação (Categorias Tipo+Metal, Nome*, Marca inline, Fornecedor, Descrição)
 *   2. Valores (Custo, Preço de venda*, Preço promocional + Lucro e % de ganho ao vivo)
 *   3. Imagens e Medidas (GalleryManager c/ câmera + Altura/Largura/Comprimento/Peso)
 *   4. Estoque Inicial (oculto quando há variações)
 *   5. E-commerce (Publicar, Destaque, Slug automático)
 *   6. Variações (estoque por revendedora)
 *   7. Botões (renderizados por ProductFormCreateButtons / pelo host no editar)
 */
export const ProductForm = React.forwardRef<ProductFormHandle, ProductFormProps>(
  function ProductForm(
    {
      mode,
      initialProduct,
      onSaved,
      onCancel,
      showStockWherePanel = false,
      lockInitialStock = false,
      onSavingChange,
      preloaded = null,
      skuSlot,
      editSkuEcommerce = null,
    },
    ref,
  ) {
    const [isLoadingMeta, setIsLoadingMeta] = useState(false)
    const [isSaving, setIsSaving] = useState(false)

    // Metadados auxiliares
    const [brands, setBrands] = useState<Brand[]>([])
    const [resellers, setResellers] = useState<Reseller[]>([])
    const [categories, setCategories] = useState<ProductCategory[]>([])
    const [knownSuppliers, setKnownSuppliers] = useState<string[]>([])

    // Inline criação de Marca
    const [isCreatingBrand, setIsCreatingBrand] = useState(false)
    const [newBrandName, setNewBrandName] = useState('')

    // Inline criação de Fornecedor
    const [isAddingSupplier, setIsAddingSupplier] = useState(false)
    const [newSupplierName, setNewSupplierName] = useState('')

    // Estado geral do formulário
    const [values, setValues] = useState<ProductFormValues>(emptyProductFormValues())
    const [categoryError, setCategoryError] = useState('')
    const [priceError, setPriceError] = useState('')
    // Snapshot dos valores iniciais (pós-carga) para calcular "alterado" sob demanda
    const initialValuesRef = useRef<ProductFormValues | null>(null)

    const formRef = useRef<HTMLFormElement>(null)

    useImperativeHandle(
      ref,
      () => ({
        submit: () => {
          formRef.current?.requestSubmit()
        },
        isSaving: () => isSaving,
        isDirty: () => {
          const initial = initialValuesRef.current
          if (!initial) return false
          // slug é gerado automaticamente (efeito) e não conta como alteração
          const strip = (v: ProductFormValues) => {
            const { slug: _slug, ...rest } = v
            return JSON.stringify(rest)
          }
          return strip(values) !== strip(initial)
        },
      }),
      [isSaving, values],
    )

    const setField = useCallback(
      <K extends keyof ProductFormValues>(key: K, v: ProductFormValues[K]) => {
        setValues((prev) => ({ ...prev, [key]: v }))
      },
      [],
    )

    // Carrega metadados e inicializa campos ao montar
    useEffect(() => {
      let cancelled = false
      const load = async () => {
        setIsLoadingMeta(true)
        try {
          const [brandList, resList, catList, supList] = await Promise.all([
            productCreationService.getBrands(),
            productCreationService.getActiveResellers(),
            productCreationService.getCategories(),
            productCreationService.getKnownSuppliers(),
          ])
          if (cancelled) return
          setBrands(brandList)
          setResellers(resList)
          setCategories(catList)

          const suppliersSet = new Set(supList)
          suppliersSet.add('Scaglioni Joias')
          setKnownSuppliers(Array.from(suppliersSet).sort())

          if (mode === 'edit' && initialProduct) {
            const next = buildProductFormValuesFromProduct(initialProduct, preloaded)
            initialValuesRef.current = next
            setValues(next)
          } else {
            // Criação: sem snapshot — isDirty fica falso no modo criar (o
            // rodapé do criar fecha direto, sem confirmação)
            initialValuesRef.current = null
            // Criação: produto_id gerado + defaults (marca/fornecedor Scaglioni)
            const generatedProdId = productCreationService.generateProductIdentifier()
            const scaglioniBrand =
              brandList.find((b) => b.name.toLowerCase().trim() === 'scaglioni') ||
              brandList.find((b) => b.name.toLowerCase().includes('scaglioni'))
            setValues((prev) => ({
              ...emptyProductFormValues(),
              produtoId: generatedProdId,
              marcaId: scaglioniBrand?.id || (brandList.length > 0 ? brandList[0].id : ''),
              fornecedor: 'Scaglioni Joias',
              ...prev,
            }))
          }
        } catch (err) {
          console.error('Erro ao inicializar formulário de produto:', err)
          toast.error('Erro ao carregar dados auxiliares do sistema.')
        } finally {
          if (!cancelled) setIsLoadingMeta(false)
        }
      }
      load()
      return () => {
        cancelled = true
      }
      // Recarrega quando o produto alvo de edição muda ou o preload chega
    }, [mode, initialProduct?.id, preloaded])

    // Gera slug automaticamente a partir do nome
    useEffect(() => {
      if (!values.nomeProduto.trim()) {
        setField('slug', '')
        return
      }
      const timer = setTimeout(async () => {
        const generated = await productCreationService.generateUniqueSlug(values.nomeProduto.trim())
        setField('slug', generated)
      }, 250)
      return () => clearTimeout(timer)
    }, [values.nomeProduto, setField])

    // Desabilita destaque no e-commerce se publicar for Não
    useEffect(() => {
      if (!values.publicarNoEcommerce && values.destaqueEcommerce) {
        setField('destaqueEcommerce', false)
      }
    }, [values.publicarNoEcommerce, values.destaqueEcommerce, setField])

    // Digitação sobre zero: se o campo está com "0", o novo dígito substitui o zero
    const handleNumericInput = (
      raw: string,
      key: keyof ProductFormValues,
      opts?: { integer?: boolean },
    ) => {
      let txt = raw.trim()
      if (opts?.integer) {
        txt = txt.replace(/[^0-9]/g, '')
      } else {
        txt = txt.replace(',', '.')
      }
      if (/^0\d+$/.test(txt)) {
        txt = txt.replace(/^0+/, '')
      }
      if (txt === '') {
        setField(key, '' as never)
        return
      }
      const num = opts?.integer ? parseInt(txt, 10) : parseFloat(txt)
      setField(key, (isNaN(num) ? '' : num) as never)
    }

    // Cálculos automáticos de Lucro e Percentual de ganho (não editáveis)
    const sellNum = typeof values.precoVenda === 'number' ? values.precoVenda : 0
    const costNum = typeof values.custoUnitario === 'number' ? values.custoUnitario : 0
    const calculatedProfit = sellNum - costNum
    const calculatedMarginPercent = costNum > 0 ? (calculatedProfit / costNum) * 100 : null

    // Validação de preço promocional
    const validatePrices = (): boolean => {
      const sell = Number(values.precoVenda) || 0
      const promo = Number(values.precoPromocional) || 0

      if (promo > 0 && promo >= sell) {
        setPriceError('O preço promocional deve ser estritamente menor que o preço de venda.')
        return false
      }
      setPriceError('')
      return true
    }

    // Cadastro inline de Marca
    const handleCreateBrandInline = async () => {
      if (!newBrandName.trim()) return
      try {
        const created = await productCreationService.createBrandInline(newBrandName.trim())
        setBrands((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)))
        setField('marcaId', created.id)
        setNewBrandName('')
        setIsCreatingBrand(false)
        toast.success(`Marca "${created.name}" cadastrada!`)
      } catch (err: any) {
        toast.error('Erro ao cadastrar marca: ' + (err.message || ''))
      }
    }

    // Toggle Categoria no Multi-Select
    const toggleCategory = (catId: string) => {
      setCategoryError('')
      setValues((prev) => ({
        ...prev,
        categoriaIds: prev.categoriaIds.includes(catId)
          ? prev.categoriaIds.filter((id) => id !== catId)
          : [...prev.categoriaIds, catId],
      }))
    }

    // Validação final
    const validateAll = (): boolean => {
      // 1. Validações de Identificação
      if (!values.nomeProduto.trim()) {
        toast.error('O Nome do produto é obrigatório.')
        return false
      }

      // 2. Validações de Valores
      if (!values.precoVenda || Number(values.precoVenda) <= 0) {
        toast.error('O Preço de venda é obrigatório e deve ser maior que zero.')
        return false
      }

      if (!validatePrices()) {
        toast.error('Preço promocional não pode ser maior ou igual ao preço de venda.')
        return false
      }

      // 2b. Tipo e Metal obrigatórios (sem eles o e-commerce não recebe SKU alfabética)
      const selectedCats = values.categoriaIds
        .map((id) => categories.find((c) => c.id === id))
        .filter((c): c is ProductCategory => Boolean(c))
      const hasTipo = selectedCats.some((c) => c.group !== 'metal')
      const hasMetal = selectedCats.some((c) => c.group === 'metal')
      if (!hasTipo || !hasMetal) {
        setCategoryError(
          'Selecione ao menos um Tipo e um Metal — ambos são obrigatórios para gerar a SKU do e-commerce.',
        )
        toast.error('Selecione ao menos um Tipo e um Metal.')
        return false
      }
      setCategoryError('')

      // 3. Validação de Imagem obrigatória para E-commerce
      if (values.publicarNoEcommerce && values.galleryImages.length === 0) {
        toast.error('A imagem principal é obrigatória quando "Publicar no e-commerce" estiver Sim.')
        return false
      }

      // 4. Validação do Estoque Inicial (estoque único)
      if (!values.hasVariations) {
        const q = Number(values.quantidadeInicial)
        if (q < 0 || Number.isNaN(q)) {
          toast.error('A Quantidade inicial deve ser maior ou igual a zero.')
          return false
        }
      }

      if (values.hasVariations) {
        const vars = values.variations
        if (vars.length === 0) {
          toast.error('Adicione ao menos uma variação ou desmarque a opção de variações.')
          return false
        }
        for (let i = 0; i < vars.length; i++) {
          const v = vars[i]
          if (!v.attributeValue.trim()) {
            toast.error(`Informe o valor do atributo na variação #${i + 1}.`)
            return false
          }
          if (!v.price || v.price <= 0) {
            toast.error(`Preço de venda inválido na variação #${i + 1}.`)
            return false
          }
          const initQ = typeof v.initialQuantity === 'number' ? v.initialQuantity : -1
          if (initQ < 0) {
            toast.error(
              `A Quantidade Inicial Geral da variação #${i + 1} deve ser informada (≥ 0).`,
            )
            return false
          }
        }
      }

      return true
    }

    // Salvar (chamado pelo <form onSubmit> — também via ref.submit())
    const handleSubmit = async (e: React.FormEvent) => {
      e.preventDefault()
      if (isSaving) return
      if (!validateAll()) return

      // Preparar payload
      const payload: CreateProductPayload = buildCreatePayloadFromValues(values)

      // MODO EDIÇÃO: atualiza o produto existente via updateFullProduct (nunca cria novo).
      if (mode === 'edit' && initialProduct) {
        setIsSaving(true)
        onSavingChange?.(true)
        try {
          const skuHints = productCreationService.deriveSkuHints(values.categoriaIds, categories)
          const skuEcommerce = editSkuEcommerce?.trim() || ''
          if (skuEcommerce) {
            ;(payload as CreateProductPayload & { sku_ecommerce?: string }).sku_ecommerce =
              skuEcommerce
          }
          const updated = await productCreationService.updateFullProduct(
            initialProduct.id,
            payload,
            skuHints,
          )
          toast.success('Produto atualizado com sucesso!', {
            description: `Código: ${updated.code || '—'}`,
          })
          onSaved(updated)
        } catch (err: any) {
          console.error('Erro ao atualizar produto:', err)
          toast.error(
            'Erro ao atualizar produto: ' + (err.message || 'Verifique os dados digitados.'),
          )
        } finally {
          setIsSaving(false)
          onSavingChange?.(false)
        }
        return
      }

      setIsSaving(true)
      onSavingChange?.(true)
      try {
        const created = await productCreationService.saveFullProduct(payload)
        toast.success(
          `Produto "${(created.nome_produto || created.description || '').trim()}" cadastrado com sucesso!`,
          {
            description: `Código: ${created.code || '—'}${created.sku_ecommerce ? ` • SKU E-commerce: ${created.sku_ecommerce}` : ''}`,
          },
        )
        // Histórico de preços quando há valores anteriores informados (edição futura)
        const priceHistory = buildPriceHistoryInput(values)
        if (priceHistory) {
          await productCreationService.recordPriceChange(
            created.id,
            priceHistory.oldSell,
            priceHistory.newSell,
            priceHistory.oldPromo,
            priceHistory.newPromo,
            priceHistory.oldCost,
            priceHistory.newCost,
            'Cadastro de produto',
          )
        }
        onSaved(created)
      } catch (err: any) {
        console.error('Erro ao salvar produto:', err)
        toast.error('Erro ao salvar produto: ' + (err.message || 'Verifique os dados digitados.'))
      } finally {
        setIsSaving(false)
        onSavingChange?.(false)
      }
    }

    const inputCls = 'h-10 text-xs rounded-md border border-[#E5DFD5] bg-white text-[#2D2A26]'

    if (isLoadingMeta) {
      return (
        <div className="py-20 flex flex-col items-center justify-center text-[#6B655E] gap-2">
          <Loader2 className="h-7 w-7 animate-spin text-[#C6A664]" />
          <span className="text-sm font-medium">Preparando formulário...</span>
        </div>
      )
    }

    return (
      <form ref={formRef} onSubmit={handleSubmit} className="p-6 space-y-8">
        {/* SEÇÃO 1 (extraída): IDENTIFICAÇÃO */}
        {mode === 'edit' && skuSlot && <div className="pt-1">{skuSlot}</div>}
        <ProductFormIdentificacaoSection
          values={values}
          setField={setField}
          categories={categories}
          categoryError={categoryError}
          toggleCategory={toggleCategory}
          brands={brands}
          knownSuppliers={knownSuppliers}
          isCreatingBrand={isCreatingBrand}
          setIsCreatingBrand={setIsCreatingBrand}
          newBrandName={newBrandName}
          setNewBrandName={setNewBrandName}
          handleCreateBrandInline={handleCreateBrandInline}
          isAddingSupplier={isAddingSupplier}
          setIsAddingSupplier={setIsAddingSupplier}
          newSupplierName={newSupplierName}
          setNewSupplierName={setNewSupplierName}
          inputCls={inputCls}
        />

        {/* SEÇÃO 2 (extraída): VALORES */}
        <ProductFormValoresSection
          values={values}
          setField={setField}
          handleNumericInput={handleNumericInput}
          validatePrices={validatePrices}
          priceError={priceError}
          sellNum={sellNum}
          costNum={costNum}
          calculatedProfit={calculatedProfit}
          calculatedMarginPercent={calculatedMarginPercent}
        />

        {/* SEÇÃO 3: IMAGENS E MEDIDAS */}
        <div className="space-y-4">
          <div className="flex items-center gap-2 border-b border-[#E5DFD5] pb-2">
            <ImageIcon className="h-4 w-4 text-[#7A5C2E]" />
            <h3 className="font-serif text-sm font-bold uppercase tracking-wider text-[#2D2A26]">
              3. Imagens e Medidas
            </h3>
          </div>

          {/* Galeria com ordenação, câmera e definição de principal */}
          <GalleryManager
            images={values.galleryImages}
            onChange={(imgs) => setField('galleryImages', imgs)}
            isEcommercePublished={values.publicarNoEcommerce}
          />

          {/* Medidas */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
            <div>
              <label className="text-xs font-semibold text-[#2D2A26] block mb-1">Altura (cm)</label>
              <Input
                type="number"
                step="0.1"
                min="0"
                value={values.alturaCm}
                onChange={(e) => handleNumericInput(e.target.value, 'alturaCm')}
                placeholder="0.0"
                className="h-9 text-xs"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-[#2D2A26] block mb-1">
                Largura (cm)
              </label>
              <Input
                type="number"
                step="0.1"
                min="0"
                value={values.larguraCm}
                onChange={(e) => handleNumericInput(e.target.value, 'larguraCm')}
                placeholder="0.0"
                className="h-9 text-xs"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-[#2D2A26] block mb-1">
                Comprimento (cm)
              </label>
              <Input
                type="number"
                step="0.1"
                min="0"
                value={values.comprimentoCm}
                onChange={(e) => handleNumericInput(e.target.value, 'comprimentoCm')}
                placeholder="0.0"
                className="h-9 text-xs"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-[#2D2A26] block mb-1">
                Peso (gramas)
              </label>
              <Input
                type="number"
                step="0.1"
                min="0"
                value={values.pesoG}
                onChange={(e) => handleNumericInput(e.target.value, 'pesoG')}
                placeholder="0.0"
                className="h-9 text-xs"
              />
            </div>
          </div>
        </div>

        {/* SEÇÃO 4: ESTOQUE INICIAL — no editar é informativo (updateFullProduct
            não altera estoque físico; gestão segue na página de Estoque) */}
        {!values.hasVariations && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 border-b border-[#E5DFD5] pb-2">
              <Boxes className="h-4 w-4 text-[#7A5C2E]" />
              <h3 className="font-serif text-sm font-bold uppercase tracking-wider text-[#2D2A26]">
                4. Estoque Inicial
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="text-xs font-semibold text-[#2D2A26] block mb-1">
                  Estoque (quantidade única)
                  {mode === 'create' && <span className="text-[#B3261E]"> *</span>}
                </label>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  value={values.quantidadeInicial}
                  disabled={lockInitialStock || mode === 'edit'}
                  onChange={(e) =>
                    handleNumericInput(e.target.value, 'quantidadeInicial', { integer: true })
                  }
                  className="h-10 text-sm font-mono font-bold"
                  required={mode === 'create'}
                />
                <span className="text-[10px] text-[#8C8275]">
                  {mode === 'edit'
                    ? 'Somente leitura no editar — o estoque é gerenciado na página de Estoque'
                    : 'Número inteiro maior ou igual a zero'}
                </span>
              </div>

              <div className="sm:col-span-2 pt-2 sm:pt-0">
                <p className="text-xs text-[#6B655E] leading-relaxed">
                  A quantidade informada é o estoque único da peça (loja física + revendedoras). Não
                  existe saldo separado de e-commerce — a publicação é só um interruptor (seção 5).
                </p>
              </div>
            </div>
          </div>
        )}

        {/* SEÇÃO 5: E-COMMERCE (interruptor; o estoque é único) */}
        <div className="space-y-4">
          <div className="flex items-center gap-2 border-b border-[#E5DFD5] pb-2">
            <Globe className="h-4 w-4 text-[#7A5C2E]" />
            <h3 className="font-serif text-sm font-bold uppercase tracking-wider text-[#2D2A26]">
              5. E-commerce
            </h3>
          </div>

          <div className="p-4 rounded-xl border border-[#E5DFD5] bg-[#FDFBF7]">
            <p className="text-xs text-[#6B655E] leading-relaxed">
              O produto não tem saldo separado para e-commerce: existe um único estoque físico
              (campo "Estoque"). Ao publicar, a vitrine mostra a disponibilidade deste estoque único
              menos as peças em posse de revendedoras.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Publicar no e-commerce */}
            <div className="p-3.5 rounded-xl border border-[#E5DFD5] bg-[#FDFBF7] flex items-center justify-between">
              <div>
                <label className="text-xs font-bold text-[#2D2A26] block">
                  Publicar no e-commerce
                </label>
                <span className="text-[11px] text-[#6B655E]">
                  Habilita o produto na vitrine e catálogo online
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[#7A5C2E]">
                  {values.publicarNoEcommerce ? 'Sim' : 'Não'}
                </span>
                <Switch
                  checked={values.publicarNoEcommerce}
                  onCheckedChange={(v) => setField('publicarNoEcommerce', v)}
                />
              </div>
            </div>

            {/* Destaque no e-commerce */}
            <div
              className={`p-3.5 rounded-xl border transition-all flex items-center justify-between ${
                !values.publicarNoEcommerce
                  ? 'border-[#E5DFD5]/60 bg-gray-50/50 opacity-60'
                  : 'border-[#E5DFD5] bg-[#FDFBF7]'
              }`}
            >
              <div>
                <label className="text-xs font-bold text-[#2D2A26] block">
                  Destaque no e-commerce
                </label>
                <span className="text-[11px] text-[#6B655E]">
                  Exibe em carrosséis e banners de destaque
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[#7A5C2E]">
                  {values.destaqueEcommerce ? 'Sim' : 'Não'}
                </span>
                <Switch
                  checked={values.destaqueEcommerce}
                  onCheckedChange={(v) => setField('destaqueEcommerce', v)}
                  disabled={!values.publicarNoEcommerce}
                />
              </div>
            </div>
          </div>

          {/* Slug gerado */}
          <div>
            <label className="text-xs font-semibold text-[#2D2A26] flex items-center gap-1 mb-1">
              <Lock className="h-3 w-3 text-[#8C8275]" /> Slug (somente leitura e bloqueado)
            </label>
            <Input
              value={values.slug}
              readOnly
              disabled
              placeholder="gerado-automaticamente-a-partir-do-nome"
              className="h-10 text-xs bg-[#F3EAD8]/40 font-mono text-[#7A5C2E] font-semibold"
            />
            <span className="text-[10px] text-[#8C8275]">
              URL amigável gerada sem acentos e espaços por hífen. O e-commerce usa o próprio nome
              do produto como título.
            </span>
          </div>
        </div>

        {/* SEÇÃO 6: VARIAÇÕES */}
        <div className="space-y-4">
          <div className="flex items-center justify-between border-b border-[#E5DFD5] pb-2">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-[#7A5C2E]" />
              <h3 className="font-serif text-sm font-bold uppercase tracking-wider text-[#2D2A26]">
                6. Variações
              </h3>
            </div>

            <div className="flex items-center gap-2">
              <label className="text-xs font-semibold text-[#2D2A26] cursor-pointer">
                Este produto possui variações
              </label>
              <Switch
                checked={values.hasVariations}
                onCheckedChange={(v) => setField('hasVariations', v)}
              />
            </div>
          </div>

          {values.hasVariations && (
            <VariationsManager
              variations={values.variations}
              onChange={(newVariations) => setField('variations', newVariations)}
              resellers={resellers}
              basePrice={Number(values.precoVenda) || 0}
            />
          )}
        </div>

        {/* SEÇÃO 7: BOTÕES (o modal host renderiza o rodapé; aqui fica o submit invisível) */}
        <button type="submit" className="hidden" aria-hidden="true" tabIndex={-1} />
      </form>
    )
  },
)

// Nota: os botões do rodapé (Seção 7) são renderizados pelo modal host
// (ProductFormCreateButtons ou o próprio modal de edição).
export { Button }
