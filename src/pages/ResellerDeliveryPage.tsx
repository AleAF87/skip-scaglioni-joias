import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowLeft,
  Barcode,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  Package,
  Plus,
  Search,
  Trash2,
  ZoomIn,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ImageLightbox } from '@/components/ImageLightbox'
import {
  buildBlocksStateFromItems,
  deliveryBlocksService,
  DeliveryBlocksState,
  normalizeOrder,
  normalizeSeq,
  PositionedDraftItem,
} from '@/services/deliveryBlocksService'
import { buildDeliveryBlocksSnapshotFromItems } from '@/lib/blocksSnapshot'
import { deliveryDraftService, DraftBasketItem } from '@/services/deliveryDraftService'
import { ConferenceModal } from '@/components/resellers/ConferenceModal'
import { BarcodeScannerModal } from '@/components/pos/BarcodeScannerModal'
import { resellerStockService } from '@/services/resellerStockService'
import { productService } from '@/services/productService'
import { formatCurrency, formatDate, getFileUrl, getProductDisplayPhoto } from '@/lib/formatters'
import { isExactCodeMatch } from '@/lib/barcodeSearch'
import { getProductFullName } from '@/types/labelContent'
import { Product, Reseller, ResellerStockItem } from '@/types'
import { useAuth } from '@/contexts/AuthContext'
import { ScanAudioSelector } from '@/components/resellers/ScanAudioSelector'
import { useScanAudio } from '@/hooks/useScanAudio'
import { useBarcodeUsbScanner } from '@/hooks/useBarcodeUsbScanner'
import { playScanFeedback } from '@/lib/scanAudioFeedback'
import {
  fetchStockTypeMaterialNames,
  resolveStockTypeMaterialNames,
} from '@/lib/stockCategoryNames'
import pb from '@/lib/pocketbase/client'

/**
 * Montagem da Maleta (página dedicada /revendedoras/entrega?reseller=<id>).
 *
 * - Modelo LISTA-RASCUNHO com posição explícita (v0.0.387): cada item sabe onde
 *   está — `block_seq` (1-based; 0 = bloco corrente) e `list_order` (posição).
 *   Ao recarregar, a lista aparece exatamente como salva (ordenada por
 *   list_order, agrupada por block_seq) — nada é recalculado nem reordenado.
 * - Item repetido (mesmo produto) → mesmo bloco do primeiro incluído; item
 *   incluído selecionando um bloco → entra NAQUELE bloco, posição sequencial
 *   seguinte; "Separar Bloco" fecha o bloco corrente e o próximo item inicia o
 *   bloco seguinte.
 * - Prazo de devolução: data com sugestão padrão de 30 dias, editável depois na
 *   maleta (campo return_deadline da entrega).
 */

const SCAN_MIN_LENGTH = 3

function isSameBasketProduct(a: Product, b: Product): boolean {
  return a.id === b.id && (a.selected_variation_id || null) === (b.selected_variation_id || null)
}

function productPhotoUrls(p: Product): string[] {
  const urls: string[] = []
  if (p.photos && p.photos.length > 0 && p.id) {
    p.photos.forEach((f) => urls.push(getFileUrl('products', p.id, f)))
  }
  if (urls.length === 0 && p.image_url) urls.push(p.image_url)
  return urls
}

/** Data local de hoje em YYYY-MM-DD (fuso do dispositivo). */
function todayLocalIsoDate(): string {
  const d = new Date()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day}`
}

/** Data local + N dias em YYYY-MM-DD. */
function plusDaysIsoDate(days: number, from?: string): string {
  const base = from ? new Date(`${from}T12:00:00`) : new Date()
  base.setDate(base.getDate() + days)
  const month = String(base.getMonth() + 1).padStart(2, '0')
  const day = String(base.getDate()).padStart(2, '0')
  return `${base.getFullYear()}-${month}-${day}`
}

/** Rótulo da divisória do bloco, ex.: "Bloco 1 — 9 peças". */
function blockDividerLabel(blockIndex: number, pieces: number): string {
  return `Bloco ${blockIndex} — ${pieces} peça${pieces === 1 ? '' : 's'}`
}

/**
 * Linha de categoria (Tipo / Material) IGUAL à página /estoque:
 * resolveStockTypeMaterialNames (links de categoria, grupo "metal" = Material,
 * fallback legado type/material) + nomes buscados no cliente quando o produto
 * veio sem expand (ex.: resolve-barcode). Nada é exibido quando o produto não
 * tem categoria nenhuma.
 */
function CategoryLine({
  product,
  names,
  className = 'text-[11px] text-[#6B655E] mt-0.5',
}: {
  product: Product
  names: Record<string, { tipo: string; material: string }>
  className?: string
}) {
  const { tipo, material } = names[product.id] || resolveStockTypeMaterialNames(product)
  if (!tipo && !material) return null
  return (
    <p className={className}>
      {tipo ? (
        <span>
          Tipo: <strong className="font-semibold text-[#2D2A26]">{tipo}</strong>
        </span>
      ) : null}
      {tipo && material ? <span> • </span> : null}
      {material ? (
        <span>
          Material: <strong className="font-semibold text-[#2D2A26]">{material}</strong>
        </span>
      ) : null}
    </p>
  )
}

export default function ResellerDeliveryPage() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { user, isSuperAdmin } = useAuth()
  const resellerId = searchParams.get('reseller') || ''

  // Retorno sonoro da leitura (bipe, código, categoria/nome e valor): switches
  // combináveis salvos por usuário no localStorage, com ref sincronizada para
  // o processScan ler sem recriar closures.
  const {
    audioFlags,
    audioFlagsRef,
    changeAudioFlags: handleAudioFlagsChange,
  } = useScanAudio(user?.id)

  const [reseller, setReseller] = useState<Reseller | null>(null)
  const [isLoadingContext, setIsLoadingContext] = useState(true)
  const [contextError, setContextError] = useState<string | null>(null)

  // Estoque geral disponível (picker) + estoque já em posse da revendedora
  const [availableProducts, setAvailableProducts] = useState<Product[]>([])
  const [productSearch, setProductSearch] = useState('')
  const [stockItems, setStockItems] = useState<ResellerStockItem[]>([])

  // Maleta (rascunho no PocketBase) — na ordem salva (list_order)
  const [draftItems, setDraftItems] = useState<DraftBasketItem[]>([])
  const [isLoadingDraft, setIsLoadingDraft] = useState(true)

  // v0.0.340 — Fix 4: enquanto a página verifica/consulta o rascunho salvo (peças
  // e blocos) antes de liberar a tela, mostra um indicador claro de carregamento.
  // Evita que a tela vazia interim seja lida como "maleta nova sem rascunho".
  const [isInitializing, setIsInitializing] = useState(true)

  // v0.0.340 — Fix 1: produtos do rascunho sem saldo atual no estoque geral.
  // Mapa productId -> quantidade atual (consultada na carga e revalidada quando
  // o estoque disponível é recarregado). Quem está com saldo 0 fica FORA da
  // lista da maleta e aparece em cartão de destaque vermelho, até a reposição.
  const [currentStock, setCurrentStock] = useState<Record<string, number>>({})

  // Leitor / digitação
  const [scanInput, setScanInput] = useState('')
  const [scanAlert, setScanAlert] = useState<string | null>(null)
  const [isProcessingScan, setIsProcessingScan] = useState(false)
  // Leitura por câmera (BarcodeScannerModal) — usa o mesmo processScan do leitor
  const [cameraOpen, setCameraOpen] = useState(false)
  const [isSubmittingDelivery, setIsSubmittingDelivery] = useState(false)
  const [deliveryNotes, setDeliveryNotes] = useState('')

  // v0.0.387 — Prazo de devolução da entrega (sugestão padrão: 30 dias)
  const [returnDeadline, setReturnDeadline] = useState<string>(() => plusDaysIsoDate(30))

  // Quadro de totais por bloco (derivado dos itens posicionados, sem registros)
  const [isCreatingBlock, setIsCreatingBlock] = useState(false)

  // v0.0.359 — Produto repetido (clique): destaque central com fundo desfocado 3s
  const [repeatNotice, setRepeatNotice] = useState<Product | null>(null)
  const repeatNoticeRef = useRef<HTMLDivElement | null>(null)
  // Nomes de Tipo/Material buscados no cliente para produtos sem expand de categorias
  const [categoryNames, setCategoryNames] = useState<
    Record<string, { tipo: string; material: string }>
  >({})
  const categoryNamesRef = useRef(categoryNames)
  categoryNamesRef.current = categoryNames
  const fetchingCategories = useRef<Set<string>>(new Set())

  // Bloco-alvo da próxima leitura: número do bloco (1-based) ou null = corrente
  const [targetBlockSeq, setTargetBlockSeq] = useState<number | null>(null)
  const targetBlockSeqRef = useRef<number | null>(null)
  targetBlockSeqRef.current = targetBlockSeq

  // Estado derivado dos blocos (contagem por bloco) — fonte: itens posicionados
  const blocksState: DeliveryBlocksState = useMemo(
    () => buildBlocksStateFromItems(draftItems),
    [draftItems],
  )

  // v0.0.396 — Ordem de exibição da maleta: bloco corrente (MONTANDO, itens com
  // block_seq 0) no TOPO; blocos anteriores em ordem DECRESCENTE (2 → 1); dentro
  // de cada bloco, itens do mais RECENTE para o mais antigo (added_seq, com
  // list_order como fallback dos itens antigos). Ao recarregar, confia no que
  // está gravado — nenhuma reordenação automática de dados, só a ordenação de
  // exibição derivada.
  const sortedDraftItems: DraftBasketItem[] = useMemo(() => {
    const blockGroup = (it: DraftBasketItem): number => {
      const seq = normalizeSeq(it.block_seq)
      return seq > 0 ? -seq : Number.MAX_SAFE_INTEGER
    }
    const withinBlock = (it: DraftBasketItem): number => {
      const added = Math.floor(Number(it.added_seq) || 0)
      const order = normalizeOrder(it.list_order)
      const key = added > 0 ? added : order
      return -key
    }
    return [...draftItems].sort((a, b) => {
      const ga = blockGroup(a)
      const gb = blockGroup(b)
      if (ga !== gb) return ga - gb
      return withinBlock(a) - withinBlock(b)
    })
  }, [draftItems])

  // Modal de conferência
  const [conferenceOpen, setConferenceOpen] = useState(false)

  // Lightbox de fotos
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [lightboxPhotos, setLightboxPhotos] = useState<string[]>([])
  const [lightboxTitle, setLightboxTitle] = useState('')
  const [lightboxIndex, setLightboxIndex] = useState(0)

  const openLightbox = (product: Product) => {
    const urls = productPhotoUrls(product)
    if (urls.length === 0) return
    setLightboxPhotos(urls)
    setLightboxTitle(
      `${product.code || ''} — ${getProductFullName(product) || product.description || product.nome_produto || 'Joia'}`,
    )
    setLightboxIndex(0)
    setLightboxOpen(true)
  }

  // ---------------------------------------------------------------------
  // Carregamento inicial: revendedora, estoque disponível, posse e rascunho
  // ---------------------------------------------------------------------
  const loadAvailableProducts = useCallback(async (term = '') => {
    try {
      const res = await productService.getProducts({
        search: term,
        status: 'available',
        perPage: 40,
      })
      setAvailableProducts(res.items.filter((p) => p.quantity > 0))
    } catch (err) {
      console.error('Erro ao carregar produtos:', err)
    }
  }, [])

  // v0.0.359 — Categoria igual ao /estoque: produtos que chegam SEM expand de
  // categorias (ex.: resolve-barcode) têm os nomes de Tipo/Material buscados no
  // cliente (links product_category_links, grupo "metal" = Material, fallback legado).
  const ensureCategoryNames = useCallback(async (products: Product[]) => {
    const toFetch: Product[] = []
    for (const p of products) {
      if (!p?.id) continue
      if (categoryNamesRef.current[p.id]) continue
      if (fetchingCategories.current.has(p.id)) continue
      const links = (p as unknown as { expand?: Record<string, unknown> }).expand?.[
        'product_category_links(product)'
      ]
      if (links || p.expand?.type || p.expand?.material) continue
      toFetch.push(p)
    }
    if (toFetch.length === 0) return
    for (const p of toFetch) fetchingCategories.current.add(p.id)
    await Promise.all(
      toFetch.map(async (p) => {
        try {
          const names = await fetchStockTypeMaterialNames(p.id)
          setCategoryNames((prev) => (prev[p.id] ? prev : { ...prev, [p.id]: names }))
        } catch {
          /* silencioso: as listas seguem sem a linha de categoria */
        } finally {
          fetchingCategories.current.delete(p.id)
        }
      }),
    )
  }, [])

  // Categoria (Tipo/Material) de UM produto, para a fala da leitura (mesma
  // resolução da linha exibida: busca no cliente quando vem sem expand).
  const fetchCategoryForProduct = useCallback(
    async (product: Product): Promise<{ tipo: string; material: string }> => {
      const existing = categoryNamesRef.current[product.id]
      if (existing) return existing
      const links = (product as unknown as { expand?: Record<string, unknown> }).expand?.[
        'product_category_links(product)'
      ]
      if (links || product.expand?.type || product.expand?.material) {
        return resolveStockTypeMaterialNames(product)
      }
      try {
        const names = await fetchStockTypeMaterialNames(product.id)
        setCategoryNames((prev) => (prev[product.id] ? prev : { ...prev, [product.id]: names }))
        return names
      } catch {
        return resolveStockTypeMaterialNames(product)
      }
    },
    [],
  )

  // Peças do rascunho e da lista de pesquisa sem expand: busca as categorias
  useEffect(() => {
    void ensureCategoryNames(draftItems.map((it) => it.product))
  }, [draftItems, ensureCategoryNames])

  useEffect(() => {
    void ensureCategoryNames(availableProducts)
  }, [availableProducts, ensureCategoryNames])

  // Destaque "repetido": some sozinho após 3s; Esc ou clique fora fecham antes
  useEffect(() => {
    if (!repeatNotice) return
    repeatNoticeRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRepeatNotice(null)
    }
    window.addEventListener('keydown', onKey)
    const timer = window.setTimeout(() => setRepeatNotice(null), 3000)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.clearTimeout(timer)
    }
  }, [repeatNotice])

  // v0.0.340 — Fix 1: consulta a quantidade ATUAL de cada produto do rascunho
  // (o product_json do rascunho congela o estoque do momento da leitura).
  const refreshCurrentStock = useCallback(async (items: DraftBasketItem[]) => {
    const ids = Array.from(new Set(items.map((it) => it.product.id)))
    const results = await Promise.all(
      ids.map(async (id) => {
        try {
          const p = await productService.getProductById(id)
          return [id, Number(p.quantity) || 0] as const
        } catch {
          // Falha pontual: mantém o estoque congelado do snapshot (não bloqueia
          // a peça por erro de rede).
          return null
        }
      }),
    )
    setCurrentStock((prev) => {
      const next = { ...prev }
      for (const r of results) {
        if (r) next[r[0]] = r[1]
      }
      return next
    })
  }, [])

  // Estoque atual dos produtos já na maleta, reavaliado sempre que a lista de
  // produtos disponíveis for recarregada (busca/repus estoque → tempo real).
  useEffect(() => {
    if (draftItems.length === 0) return
    void refreshCurrentStock(draftItems)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableProducts])

  useEffect(() => {
    let cancelled = false
    if (!resellerId) {
      setIsLoadingContext(false)
      setIsLoadingDraft(false)
      setIsInitializing(false)
      return
    }
    ;(async () => {
      try {
        const r = await resellerStockService.getResellerPublicProfile(resellerId)
        if (!cancelled) setReseller(r)
      } catch {
        if (!cancelled) setContextError('Revendedora não encontrada para este link.')
      } finally {
        if (!cancelled) setIsLoadingContext(false)
      }
      try {
        const stock = await resellerStockService.getResellerStock(resellerId)
        if (!cancelled) setStockItems(stock)
      } catch {
        /* posse é informativa — falha silenciosa */
      }
      // Rascunho: carregado na ordem SALVA (list_order) — nada é reordenado
      try {
        const drafts = await deliveryDraftService.list(resellerId)
        if (!cancelled) {
          setDraftItems(drafts)
          void refreshCurrentStock(drafts)
        }
      } catch {
        if (!cancelled) toast.error('Não foi possível carregar o rascunho salvo da maleta.')
      } finally {
        if (!cancelled) {
          setIsLoadingDraft(false)
          setIsInitializing(false)
        }
      }
      await loadAvailableProducts()
    })()
    return () => {
      cancelled = true
    }
  }, [resellerId, loadAvailableProducts, refreshCurrentStock])

  // ---------------------------------------------------------------------
  // Inclusão de produto na maleta (persiste no PocketBase na hora)
  // ---------------------------------------------------------------------
  // Retorna 'added' (nova peça), 'incremented' (repetida, +1) ou 'failed'.
  // viaScan: leitura (USB/câmera/digitação) — o destaque visual de "repetido"
  // (fundo desfocado 3s) fica só para o clique no botão Adicionar.
  const addProductToBasket = useCallback(
    async (prod: Product, viaScan = false): Promise<'added' | 'incremented' | 'failed'> => {
      if (!resellerId) return 'failed'
      const existing = draftItems.find((it) => isSameBasketProduct(it.product, prod))
      const stockQty = prod.quantity ?? 0
      const outcome: 'added' | 'incremented' = existing ? 'incremented' : 'added'
      try {
        if (existing) {
          const newQty = existing.quantity + 1
          if (newQty > stockQty) {
            setScanAlert(
              `Estoque geral possui apenas ${stockQty} unidade(s) de "${prod.code}". Não é possível adicionar mais.`,
            )
            return 'failed'
          }
          setDraftItems((prev) =>
            prev.map((it) => (it.id === existing.id ? { ...it, quantity: newQty } : it)),
          )
          await deliveryDraftService.update(existing.id, { quantity: newQty })
          if (!viaScan) {
            // Clique em peça JÁ incluída: mensagem em destaque no meio da tela,
            // com fundo desfocado, por 3 segundos (substitui o toast antigo).
            setRepeatNotice(prod)
          }
        } else {
          if (stockQty <= 0) {
            setScanAlert(
              `Peça "${prod.code} — ${prod.description || prod.nome_produto}" sem saldo disponível no estoque geral (0 unidades).`,
            )
            return 'failed'
          }
          // Posição do novo item (v0.0.387):
          // - bloco-alvo selecionado (targetBlockSeqRef) → entra NAQUELE bloco;
          // - peça repetida → mesmo bloco do primeiro incluído;
          // - caso contrário → bloco corrente (0 = sem bloco ainda).
          let blockSeq = 0
          if (targetBlockSeqRef.current) {
            blockSeq = targetBlockSeqRef.current
          } else if (existing) {
            blockSeq = 0
          } else {
            const located = await deliveryBlocksService.locateBlockForProduct(resellerId, prod.id)
            blockSeq = located || 0
          }
          // Peça repetida (mesmo produto, sem bloco-alvo): bloco do 1º incluído.
          // added_seq segue o bloco localizado (abaixo).
          const listOrder = await deliveryBlocksService.assignPosition(resellerId, blockSeq)
          // v0.0.396 — added_seq = posição de INCLUSÃO dentro do bloco-alvo:
          // maior added_seq (fallback list_order) já gravado NAQUELE bloco + 1.
          // Calculado na hora da inclusão, sem reescrita em lote de outros itens.
          const blockMates = draftItems.filter((it) => normalizeSeq(it.block_seq) === blockSeq)
          const maxInBlock = blockMates.reduce((m, it) => {
            const added = Math.floor(Number(it.added_seq) || 0)
            const order = normalizeOrder(it.list_order)
            return Math.max(m, added > 0 ? added : order)
          }, 0)
          const addedSeq = maxInBlock + 1
          const item = await deliveryDraftService.add(resellerId, {
            product_id: prod.id,
            quantity: 1,
            selling_price: prod.selling_price || 0,
            block_seq: blockSeq,
            list_order: listOrder,
            added_seq: addedSeq,
          })
          setDraftItems((prev) => [...prev, item])
          // Estoque atual fica conhecido na hora (evita max velho no campo de qtd)
          setCurrentStock((prev) => ({ ...prev, [prod.id]: stockQty }))
          toast.success(`Adicionada à maleta: ${prod.code}`)
        }
        void ensureCategoryNames([prod])
        setScanAlert(null)
        return outcome
      } catch (err) {
        console.error('Erro ao persistir item da maleta:', err)
        toast.error('Falha ao salvar o item no PocketBase. Tente novamente.')
        return 'failed'
      }
    },
    [draftItems, resellerId, ensureCategoryNames],
  )

  const removeDraftItem = async (draftId: string) => {
    const removed = draftItems.find((it) => it.id === draftId)
    if (!removed) return
    setDraftItems((prev) => prev.filter((it) => it.id !== draftId))
    try {
      await deliveryDraftService.remove(draftId)
    } catch {
      toast.error('Falha ao remover o item do rascunho salvo.')
      if (removed) setDraftItems((prev) => [...prev, removed])
    }
  }

  const changeDraftQty = async (draftId: string, qty: number) => {
    const item = draftItems.find((it) => it.id === draftId)
    if (!item) return
    // Fix 1 (v0.0.340): limite pela quantidade ATUAL do estoque geral (o
    // product_json do rascunho congela o estoque do momento da leitura).
    const maxQty = currentStock[item.product.id] ?? item.product.quantity ?? qty
    const safeQty = Math.max(1, Math.min(qty || 1, maxQty))
    setDraftItems((prev) =>
      prev.map((it) => (it.id === draftId ? { ...it, quantity: safeQty } : it)),
    )
    try {
      await deliveryDraftService.update(draftId, { quantity: safeQty })
    } catch {
      toast.error('Falha ao atualizar a quantidade no rascunho salvo.')
    }
  }

  // ---------------------------------------------------------------------
  // Resolução do código lido (leitor físico ou digitação)
  // ---------------------------------------------------------------------
  // Retorna true somente quando o produto entrou na maleta.
  const processScan = useCallback(
    async (rawCode: string): Promise<boolean> => {
      const code = (rawCode || '').trim()
      if (!code) return false
      setScanInput('')
      setIsProcessingScan(true)
      setScanAlert(null)
      let soundPlayed = false
      try {
        let found: Product | undefined = undefined
        try {
          const resolved = await productService.resolveBarcode(code)
          if (resolved?.matched && resolved.product) {
            found = resolved.product as Product
          } else if (resolved?.ambiguous && resolved.variations?.length) {
            setScanAlert(
              resolved.message ||
                `Código possui variações (${resolved.variations
                  .map((v) => v.variacao)
                  .join(', ')}). Leia o código completo da variação.`,
            )
            void playScanFeedback(audioFlagsRef.current, 'notFound', code)
            soundPlayed = true
            return false
          }
        } catch (err) {
          // Falha de resolução (rede/servidor) NUNCA escapa mais: o fallback
          // local, a busca e este catch mostram o código lido e tocam o bipe
          // de erro padrão (o mesmo de "não encontrado").
          console.error('Erro ao resolver o código lido:', err)
          setScanAlert(
            `Erro ao consultar o código "${code}" no servidor. A peça NÃO foi adicionada — tente novamente.`,
          )
          void playScanFeedback(audioFlagsRef.current, 'failed', code)
          soundPlayed = true
          return false
        }
        if (!found) {
          found = availableProducts.find((p) => isExactCodeMatch(p, code))
        }
        if (!found) {
          try {
            const res = await productService.getProducts({ search: code, perPage: 10 })
            found = res.items.find((p) => isExactCodeMatch(p, code))
          } catch (err) {
            console.error('Erro na busca por código:', err)
            setScanAlert(
              `Erro ao consultar o código "${code}" no servidor. A peça NÃO foi adicionada — tente novamente.`,
            )
            void playScanFeedback(audioFlagsRef.current, 'failed', code)
            soundPlayed = true
            return false
          }
        }
        if (!found) {
          setScanAlert(`Código "${code}" não encontrado no cadastro de produtos.`)
          void playScanFeedback(audioFlagsRef.current, 'notFound', code)
          soundPlayed = true
          return false
        }
        // Código-base de produto com variações não movimenta estoque: exige a variação
        if (
          !found.selected_variation_id &&
          (found.expand?.['product_variations(product)'] || []).length > 0
        ) {
          setScanAlert(
            `O código "${found.code}" possui variações. Leia o código completo da variação (ex.: "${found.code} Aro 16").`,
          )
          void playScanFeedback(audioFlagsRef.current, 'failed', code)
          soundPlayed = true
          return false
        }
        const result = await addProductToBasket(found, true)
        const added = result !== 'failed'
        setTargetBlockSeq(null)
        if (!soundPlayed) {
          // Categoria igual ao /estoque na voz (não a primeira categoria do link,
          // que pode ser o metal): busca no cliente quando o produto vem sem expand.
          let category: { tipo: string; material: string } | null = null
          if (audioFlagsRef.current.name || audioFlagsRef.current.value) {
            category = await fetchCategoryForProduct(found)
          }
          // Trechos de voz em ordem: código (rate 2.0) → categoria/nome → valor
          // (sem a palavra "reais"). Peça repetida: "repetido" no FINAL da fala.
          void playScanFeedback(
            audioFlagsRef.current,
            added ? 'ok' : 'failed',
            code,
            added ? found : undefined,
            category,
            result === 'incremented' ? 'repetido' : null,
          )
        }
        return added
      } catch (err) {
        // Qualquer falha não tratada acima (adicionar à maleta, estado, etc.)
        // NUNCA fica silenciosa: mensagem visível com o código lido + bipe de erro.
        console.error('Erro ao processar a leitura:', err)
        setScanAlert(
          `Erro ao processar a leitura do código "${code}". A peça NÃO foi adicionada — tente novamente.`,
        )
        void playScanFeedback(audioFlagsRef.current, 'notFound', code)
        return false
      } finally {
        setIsProcessingScan(false)
      }
    },
    [availableProducts, addProductToBasket, fetchCategoryForProduct],
  )

  // Marca o bloco-alvo da próxima leitura (USB, câmera ou digitação):
  // o cartão do bloco no quadro de totais é clicável e a peça lida a seguir
  // entra naquele bloco (ver addProductToBasket / processScan).
  const handleBlockCardClick = useCallback((blockSeq: number | null) => {
    setTargetBlockSeq((current) => (current === blockSeq ? null : blockSeq))
  }, [])

  // Fila de 1 slot: leitura durante consulta pendente não se perde
  const processScanRef = useRef(processScan)
  processScanRef.current = processScan
  const isProcessingRef = useRef(false)
  const pendingScanRef = useRef<string | null>(null)

  const enqueueScan = useCallback((code: string) => {
    if (isProcessingRef.current) {
      pendingScanRef.current = code
      return
    }
    isProcessingRef.current = true
    void processScanRef.current(code).finally(() => {
      isProcessingRef.current = false
      const next = pendingScanRef.current
      pendingScanRef.current = null
      if (next) enqueueScan(next)
    })
  }, [])

  // Callback do BarcodeScannerModal: mesmo processScan do leitor/digitação.
  // Fecha o modal somente quando o produto entrou na maleta; em erro, mantém aberto.
  const handleCameraScan = useCallback(async (code: string): Promise<boolean> => {
    const added = await processScanRef.current(code)
    if (added) setCameraOpen(false)
    return added
  }, [])

  // ---------------------------------------------------------------------
  // Leitor global (fase capture): capturador padrão do sistema
  // (useBarcodeUsbScanner, extraído daqui) — lê em qualquer lugar da página, sem
  // foco; rajada <250ms = leitor; Enter encerra; limpa o valor anterior.
  // Com o modal da câmera aberto, o leitor global não captura teclas.
  // ---------------------------------------------------------------------
  useBarcodeUsbScanner(enqueueScan, { enabled: !cameraOpen, minLength: SCAN_MIN_LENGTH })

  // ---------------------------------------------------------------------
  // Totais e confirmação da entrega
  // ---------------------------------------------------------------------
  // v0.0.340 — Fix 1: itens do rascunho SEM saldo atual no estoque geral ficam
  // FORA da lista da maleta e viram cartão de destaque vermelho. A lista é
  // reavaliada em tempo real: ao repor o estoque, a peça volta automaticamente.
  const { inStockDraftItems, outOfStockDraftItems } = useMemo(() => {
    if (Object.keys(currentStock).length === 0) {
      return { inStockDraftItems: sortedDraftItems, outOfStockDraftItems: [] as DraftBasketItem[] }
    }
    const inStock: DraftBasketItem[] = []
    const outOfStock: DraftBasketItem[] = []
    for (const it of sortedDraftItems) {
      const cur = currentStock[it.product.id]
      if (cur !== undefined && cur <= 0) outOfStock.push(it)
      else inStock.push(it)
    }
    return { inStockDraftItems: inStock, outOfStockDraftItems: outOfStock }
  }, [sortedDraftItems, currentStock])

  const totalPieces = useMemo(
    () => inStockDraftItems.reduce((acc, it) => acc + it.quantity, 0),
    [inStockDraftItems],
  )
  const totalValue = useMemo(
    () => inStockDraftItems.reduce((acc, it) => acc + it.quantity * it.selling_price, 0),
    [inStockDraftItems],
  )
  const handQty = useMemo(() => stockItems.reduce((acc, it) => acc + it.quantity, 0), [stockItems])

  const handleConfirmDelivery = async () => {
    // Fix 1: confirmação usa SOMENTE as peças com saldo — o que está sem
    // estoque fica no rascunho (não some), para voltar após a reposição.
    if (!resellerId || inStockDraftItems.length === 0) return
    setIsSubmittingDelivery(true)
    try {
      // Retrato dos blocos (seq + IDs das peças) gravado NA maleta cadastrada,
      // construído a partir dos ITENS posicionados (v0.0.387).
      const snapshot = buildDeliveryBlocksSnapshotFromItems(inStockDraftItems)
      const delivery = await resellerStockService.createDelivery({
        reseller_id: resellerId,
        items: inStockDraftItems.map((it) => ({
          product_id: it.product.id,
          quantity: it.quantity,
          selling_price: it.selling_price,
        })),
        notes: deliveryNotes.trim() || undefined,
        return_deadline: returnDeadline || undefined,
      })
      const deliveryId = delivery?.delivery_id
      if (deliveryId && snapshot.length > 0) {
        try {
          await pb
            .collection('reseller_deliveries')
            .update(deliveryId, { blocks_snapshot: snapshot })
        } catch (err) {
          console.error('Erro ao gravar o retrato dos blocos na maleta:', err)
          toast.error('Entrega confirmada, mas o retrato dos blocos não ficou gravado na maleta.')
        }
      }
      await deliveryDraftService.clear(resellerId)
      await deliveryBlocksService.clear(resellerId)
      setDraftItems([])
      setDeliveryNotes('')
      setReturnDeadline(plusDaysIsoDate(30))
      toast.success('Entrega confirmada! Estoque geral debitado e posse da revendedora atualizada.')
      navigate('/revendedoras?reseller=' + encodeURIComponent(resellerId))
    } catch (err) {
      console.error('Erro ao confirmar entrega:', err)
      toast.error('Falha ao confirmar a entrega. Verifique e tente novamente.')
    } finally {
      setIsSubmittingDelivery(false)
    }
  }

  // ---------------------------------------------------------------------
  // "Separar Bloco": fecha o bloco corrente (itens sem bloco viram o próximo)
  // ---------------------------------------------------------------------
  const handleSeparateBlock = async () => {
    if (!resellerId || isCreatingBlock) return
    const openPieces = inStockDraftItems.filter((it) => normalizeSeq(it.block_seq) <= 0)
    const openPieceCount = openPieces.reduce((acc, it) => acc + it.quantity, 0)
    if (openPieceCount <= 0) {
      toast.error('Nenhuma peça lançada desde o último bloco para separar.')
      return
    }
    setIsCreatingBlock(true)
    try {
      const seq = await deliveryBlocksService.closeCurrentBlock(resellerId)
      if (seq > 0) {
        setDraftItems((prev) =>
          prev.map((it) =>
            Math.floor(Number(it.block_seq) || 0) <= 0 ? { ...it, block_seq: seq } : it,
          ),
        )
        toast.success(
          `Bloco ${seq} separado com ${openPieceCount} peça(s). Clique no bloco para ler peças nele.`,
        )
      }
    } catch (err) {
      console.error('Erro ao separar bloco:', err)
      toast.error('Falha ao salvar o bloco no PocketBase. Tente novamente.')
    } finally {
      setIsCreatingBlock(false)
    }
  }

  // ---------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------
  if (!resellerId) {
    return (
      <div className="p-10 text-center space-y-4">
        <Package className="h-10 w-10 text-[#C6A664] mx-auto" />
        <p className="text-sm font-semibold text-[#2D2A26]">
          Nenhuma revendedora selecionada para a montagem da maleta.
        </p>
        <Button asChild className="bg-[#7A5C2E] hover:bg-[#634923] text-white">
          <Link to="/revendedoras">Ir para Revendedoras</Link>
        </Button>
      </div>
    )
  }

  const photoBox =
    'relative group h-14 w-14 rounded-lg bg-neutral-100 border border-[#E5DFD5] shrink-0 overflow-hidden flex items-center justify-center'

  // Quadro de totais dos blocos: colunas crescem a cada novo bloco
  const closedTotal = blocksState.closedBlocks.reduce((a, b) => a + b, 0)
  const hasBlocks = blocksState.closedBlocks.length > 0
  // v0.0.364 — Bloco EM ABERTO somando ao vivo: as peças lançadas desde o
  // último "Separar Bloco" aparecem sempre como a próxima coluna do quadro
  // ("Bloco 1 = 1" já na primeira peça lida), antes de o bloco ser fechado.
  // É SÓ exibição: a contagem é derivada do estado do rascunho
  // (totalPieces - peças já em blocos fechados), sem gravar nada novo.
  const openBlockPieces = Math.max(0, totalPieces - closedTotal)
  const openBlockSeq = blocksState.closedBlocks.length + 1
  const showOpenBlockColumn = hasBlocks || openBlockPieces > 0 || totalPieces > 0
  const columnCount = blocksState.closedBlocks.length + (showOpenBlockColumn ? 1 : 0)
  const blocksSummary = (
    <div
      className="rounded-xl border border-[#C6A664]/60 overflow-x-auto text-[11px] max-w-full"
      aria-label="Totais por bloco"
    >
      <table className="border-collapse">
        <thead>
          <tr className="bg-[#F3EAD8]">
            <th
              colSpan={Math.max(1, columnCount)}
              className="px-3 py-1 text-[#7A5C2E] font-bold border-b border-[#C6A664]/60"
            >
              blocos
            </th>
            <th
              rowSpan={3}
              className="px-3 py-2 text-[#7A5C2E] font-bold border-l border-[#C6A664]/60 align-middle whitespace-nowrap"
            >
              total
            </th>
          </tr>
          <tr>
            {blocksState.closedBlocks.map((pieces, idx) => (
              <th
                key={`block-${idx}-${pieces}`}
                className="px-3 py-1 text-center text-[#2D2A26] font-semibold border-b border-t border-[#C6A664]/40 whitespace-nowrap"
              >
                bloco {idx + 1}
              </th>
            ))}
            {showOpenBlockColumn ? (
              <th
                key={`block-open-${openBlockSeq}`}
                title="Bloco em aberto — peças desde o último 'Separar Bloco'"
                className="px-3 py-1 text-center text-[#8C8275] font-semibold border-b border-t border-dashed border-[#C6A664]/40 whitespace-nowrap"
              >
                bloco {openBlockSeq} *
              </th>
            ) : (
              <th className="px-3 py-1 text-center text-[#8C8275] font-normal border-b border-t border-[#C6A664]/40">
                —
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          <tr>
            {blocksState.closedBlocks.map((pieces, idx) => (
              <td
                key={`qty-${idx}-${pieces}`}
                className="p-0 border-t border-[#C6A664]/40 whitespace-nowrap"
              >
                <button
                  type="button"
                  onClick={() => handleBlockCardClick(idx + 1)}
                  aria-pressed={targetBlockSeq === idx + 1}
                  aria-label={`Ler próximas peças no bloco ${idx + 1} (${pieces} peça(s))`}
                  className={`w-full h-full px-3 py-1 text-center text-[#2D2A26] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A5C2E] ${
                    targetBlockSeq === idx + 1
                      ? 'bg-[#7A5C2E] text-white font-bold'
                      : 'hover:bg-[#F3EAD8]'
                  }`}
                >
                  <strong>{pieces}</strong> peça(s)
                </button>
              </td>
            ))}
            {showOpenBlockColumn ? (
              <td className="p-0 border-t border-dashed border-[#C6A664]/40 whitespace-nowrap">
                <button
                  type="button"
                  onClick={() => setTargetBlockSeq(null)}
                  aria-pressed={targetBlockSeq === null}
                  aria-label={`Ler próximas peças no bloco em aberto ${openBlockSeq} (${openBlockPieces} peça(s))`}
                  title="Bloco em aberto — leitura normal, sem bloco-alvo"
                  className={`w-full h-full px-3 py-1 text-center text-[#2D2A26] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A5C2E] ${
                    targetBlockSeq === null
                      ? 'bg-[#7A5C2E] text-white font-bold'
                      : 'hover:bg-[#F3EAD8]'
                  }`}
                >
                  <strong>{openBlockPieces}</strong> peça(s)
                </button>
              </td>
            ) : (
              <td className="px-3 py-1 text-center text-[#8C8275] border-t border-[#C6A664]/40">
                nenhuma peça separada
              </td>
            )}
            <td className="px-3 py-1 text-center font-bold text-[#7A5C2E] bg-[#FDFBF7] border-l border-t border-[#C6A664]/40 whitespace-nowrap">
              {totalPieces} peça(s)
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  )

  const renderPhoto = (product: Product, alt: string) => {
    const photo = getProductDisplayPhoto(product)
    if (!photo) {
      return (
        <span className={`${photoBox} cursor-default`} aria-hidden="true">
          <Package className="h-5 w-5 text-[#C6A664]" />
        </span>
      )
    }
    return (
      <button
        type="button"
        onClick={() => openLightbox(product)}
        className={`${photoBox} hover:border-[#C6A664] cursor-pointer`}
        title="Ampliar foto"
        aria-label={`Ampliar foto de ${alt}`}
      >
        <img
          src={photo}
          alt={alt}
          width={56}
          height={56}
          className="h-full w-full object-cover group-hover:scale-105 transition-transform"
        />
        <span className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white">
          <ZoomIn className="h-4 w-4" />
        </span>
      </button>
    )
  }

  // Fix 4 (v0.0.340): enquanto o rascunho/blocos estão sendo verificados no
  // servidor, mostra indicador claro — a tela vazia interim não é "maleta nova".
  if (isInitializing) {
    return (
      <div
        className="p-10 flex flex-col items-center justify-center gap-3 min-h-[50vh]"
        role="status"
        aria-live="polite"
      >
        <Loader2 className="h-8 w-8 animate-spin text-[#C6A664]" aria-hidden="true" />
        <p className="text-sm font-semibold text-[#2D2A26]">
          Carregando maleta — verificando rascunho salvo...
        </p>
        <p className="text-xs text-[#6B655E]">
          Consultando peças e blocos já gravados para esta revendedora.
        </p>
      </div>
    )
  }

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto space-y-6">
      {/* Cabeçalho da página (espaçosa, sem modal) */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <Button asChild variant="outline" size="icon" className="border-[#E5DFD5]">
            <Link to="/revendedoras" aria-label="Voltar para Revendedoras">
              <ArrowLeft className="h-4 w-4" />
            </Link>
          </Button>
          <div>
            <h1 className="font-serif text-2xl font-bold text-[#2D2A26]">Montagem da Maleta</h1>
            <p className="text-xs text-[#6B655E]">
              {isLoadingContext
                ? 'Carregando revendedora...'
                : reseller
                  ? `Revendedora: ${reseller.name}`
                  : contextError}
            </p>
          </div>
        </div>
        <Badge variant="outline" className="border-[#C6A664] text-[#7A5C2E] text-xs">
          Rascunho salvo automaticamente no servidor
        </Badge>
      </div>

      {/* Retorno sonoro da leitura (bipe e voz) */}
      <ScanAudioSelector value={audioFlags} onChange={handleAudioFlagsChange} />

      {/* Leitor de código de barras — lê sem precisar de foco no campo */}
      <Card className="border-[#C6A664]/60 bg-[#FDFBF7]">
        <CardContent className="p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-xs font-bold text-[#7A5C2E] flex items-center gap-1.5">
              <Barcode className="h-4 w-4" />
              Leitor de Código de Barras
              <span className="text-[10px] font-normal text-[#2E7D4F] bg-emerald-100 px-1.5 py-0.5 rounded">
                Ativo em toda a página
              </span>
            </Label>
            <span className="text-[10px] text-[#6B655E]">
              Basta disparar o leitor — não precisa clicar no campo
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Barcode className="absolute left-3 top-3 h-4 w-4 text-[#7A5C2E]" />
              <Input
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    // O hook global (useBarcodeUsbScanner) já processou o Enter
                    // do LEITOR (e.defaultPrevented = true): a rajada vem completa
                    // pelo onScan — o campo não processa de novo (nunca em dobro).
                    if (e.defaultPrevented) return
                    e.preventDefault()
                    const code = scanInput.trim()
                    if (code) {
                      setScanInput('')
                      void processScan(code)
                    }
                  }
                }}
                placeholder="Ou digite o código aqui e pressione Enter..."
                className="pl-9 text-sm bg-white border-[#C6A664] focus-visible:ring-[#7A5C2E] font-mono h-10"
                aria-label="Código de barras da peça"
              />
              {isProcessingScan && (
                <Loader2 className="absolute right-3 top-3 h-4 w-4 text-[#7A5C2E] animate-spin" />
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-10 w-10 shrink-0 border-[#C6A664] text-[#7A5C2E]"
              onClick={() => setCameraOpen(true)}
              aria-label="Ler código de barras com a câmera"
              title="Ler com a câmera"
            >
              <Camera className="h-4 w-4" />
            </Button>
          </div>
          {scanAlert && (
            <div className="p-2 rounded-lg bg-red-100 border border-red-300 text-red-900 text-xs font-semibold flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
              <span>{scanAlert}</span>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Coluna esquerda: estoque geral + posse atual */}
        <div className="lg:col-span-7 space-y-6">
          <Card className="border-[#E5DFD5] bg-white">
            <CardHeader className="pb-3 border-b border-[#E5DFD5] bg-[#FDFBF7] space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-serif text-base font-bold text-[#2D2A26]">
                  Estoque Geral Disponível
                </h2>
                <span className="text-[11px] text-[#6B655E]">{availableProducts.length} itens</span>
              </div>
              <div className="relative">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-[#A8A196]" />
                <Input
                  placeholder="Buscar por código ou descrição..."
                  value={productSearch}
                  onChange={(e) => {
                    setProductSearch(e.target.value)
                    void loadAvailableProducts(e.target.value)
                  }}
                  className="pl-9 text-xs bg-white"
                  aria-label="Buscar produto no estoque geral"
                />
              </div>
            </CardHeader>
            <CardContent className="p-3 max-h-[420px] overflow-y-auto space-y-2">
              {availableProducts.length === 0 ? (
                <p className="text-center py-8 text-xs text-[#8C8275]">
                  Nenhum produto disponível no estoque geral da loja no momento.
                </p>
              ) : (
                availableProducts.map((prod, idx) => (
                  <div
                    key={`${prod.id}-${idx}`}
                    className="flex items-center justify-between p-2.5 rounded-xl border border-[#E5DFD5] hover:border-[#C6A664] hover:bg-[#FDFBF7] transition-all gap-3"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      {renderPhoto(prod, prod.description || prod.nome_produto || 'Joia')}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold text-[#7A5C2E]">
                            {prod.code}
                          </span>
                          <span className="text-xs font-semibold text-[#2D2A26] truncate">
                            {prod.description || prod.nome_produto}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#6B655E] mt-0.5">
                          Disponível: <strong>{prod.quantity}</strong> un •{' '}
                          {formatCurrency(prod.selling_price)}
                        </p>
                        <CategoryLine product={prod} names={categoryNames} />
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        void addProductToBasket(prod, targetBlockSeqRef.current !== null)
                      }
                      className="text-xs border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] h-8 px-2.5 shrink-0"
                    >
                      Adicionar
                    </Button>
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          <Card className="border-[#E5DFD5] bg-white">
            <CardHeader className="pb-3 border-b border-[#E5DFD5] bg-[#FDFBF7]">
              <div className="flex items-center justify-between">
                <h2 className="font-serif text-base font-bold text-[#2D2A26]">Já em Consignação</h2>
                <span className="text-[11px] text-[#6B655E]">{handQty} peças em poder</span>
              </div>
            </CardHeader>
            <CardContent className="p-3 max-h-[280px] overflow-y-auto space-y-2">
              {stockItems.length === 0 ? (
                <p className="text-center py-6 text-xs text-[#8C8275]">
                  A revendedora ainda não tem peças em consignação.
                </p>
              ) : (
                stockItems.map((it, idx) => {
                  const prod = it.expand?.product
                  if (!prod) return null
                  return (
                    <div
                      key={`${it.id}-${idx}`}
                      className="flex items-center justify-between p-2.5 rounded-xl border border-[#E5DFD5]/80 gap-3"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        {renderPhoto(prod, prod.description || prod.nome_produto || 'Joia')}
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#2D2A26] truncate">
                            <span className="font-mono font-bold text-[#7A5C2E] mr-2">
                              {prod.code}
                            </span>
                            {prod.description || prod.nome_produto}
                          </p>
                          <p className="text-[11px] text-[#6B655E] mt-0.5">
                            {it.quantity} un •{' '}
                            {formatCurrency(it.selling_price || prod.selling_price || 0)}
                          </p>
                        </div>
                      </div>
                    </div>
                  )
                })
              )}
            </CardContent>
          </Card>
        </div>

        {/* Coluna direita: MALETA (na ordem salva, list_order por bloco) */}
        <div className="lg:col-span-5">
          <Card className="border-[#C6A664]/60 bg-white lg:sticky lg:top-6">
            <CardHeader className="pb-3 border-b border-[#E5DFD5] bg-[#F3EAD8]/40">
              <div className="flex items-center justify-between">
                <h2 className="font-serif text-base font-bold text-[#2D2A26]">Maleta</h2>
                <Badge variant="outline" className="border-[#C6A664] text-[#7A5C2E]">
                  {totalPieces} peças
                </Badge>
              </div>
              <p className="text-[11px] text-[#6B655E]">
                Cada peça incluída é salva automaticamente no PocketBase — a lista aparece em
                qualquer dispositivo desta revendedora, exatamente como salva.
              </p>
            </CardHeader>
            <CardContent className="p-4 space-y-4">
              {/* Topo da lista da maleta: Separar Bloco + quadro de totais + conferência */}
              <div className="flex items-start gap-3 flex-wrap">
                <Button
                  type="button"
                  onClick={() => void handleSeparateBlock()}
                  disabled={isCreatingBlock || totalPieces === 0}
                  className="bg-[#C6A664] hover:bg-[#B09050] text-white text-xs h-9 shadow-sm shrink-0"
                >
                  {isCreatingBlock ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" /> Separando...
                    </>
                  ) : (
                    <>
                      <Plus className="h-4 w-4" /> Separar Bloco
                    </>
                  )}
                </Button>
                {/* Fix 3 (v0.0.340): Conferência só para superuser, em VERMELHO */}
                {isSuperAdmin && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setConferenceOpen(true)}
                    className="border-red-500 text-red-700 hover:bg-red-50 text-xs h-9 shrink-0"
                  >
                    <ClipboardCheck className="h-4 w-4" /> Conferência
                  </Button>
                )}
                {blocksSummary}
              </div>

              {isInitializing ? (
                <div className="py-8 flex items-center justify-center text-xs text-[#8C8275] gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> Carregando maleta...
                </div>
              ) : isLoadingDraft ? (
                <div className="py-8 flex items-center justify-center text-xs text-[#8C8275] gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> Carregando rascunho salvo...
                </div>
              ) : inStockDraftItems.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#8C8275]">
                  Nenhuma peça adicionada à maleta ainda. Dispare o leitor ou toque em
                  &ldquo;Adicionar&rdquo;.
                </div>
              ) : (
                <>
                  {/* Cartões de destaque vermelho: peças do rascunho SEM saldo atual */}
                  {outOfStockDraftItems.length > 0 && (
                    <div className="space-y-2">
                      <div
                        className="flex items-center gap-2 text-[11px] font-bold text-red-800"
                        role="status"
                      >
                        <AlertTriangle className="h-4 w-4 text-red-600" aria-hidden="true" />
                        {outOfStockDraftItems.length} peça(s) do rascunho sem saldo no estoque geral
                        — fora da maleta até a reposição:
                      </div>
                      {outOfStockDraftItems.map((it) => (
                        <div
                          key={`oos-${it.id}`}
                          className="flex items-center justify-between gap-2.5 p-2.5 rounded-lg bg-red-50 border-2 border-red-400 text-xs"
                        >
                          {renderPhoto(
                            it.product,
                            it.product.description || it.product.nome_produto || 'Joia',
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold text-red-900 truncate">
                              {getProductFullName(it.product) ||
                                it.product.description ||
                                it.product.nome_produto}
                            </p>
                            <p className="text-[11px] text-red-800 flex items-center gap-1.5 flex-wrap">
                              <span className="font-mono font-bold">{it.product.code}</span>
                              {it.product.variacao ? <span>— {it.product.variacao}</span> : null}
                              <span>•</span>
                              <span>0 un disponíveis</span>
                              <span>•</span>
                              <span>{formatCurrency(it.selling_price)}/un</span>
                            </p>
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => void removeDraftItem(it.id)}
                            className="h-7 w-7 text-red-800 hover:bg-red-100 shrink-0"
                            aria-label={`Remover ${it.product.code} sem estoque do rascunho`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                    {inStockDraftItems.map((it, idx) => {
                      // A ordem SALVA é a da lista (list_order): a divisória do bloco
                      // aparece quando o block_seq muda de um item para o próximo.
                      const seq = Math.max(0, Math.floor(Number(it.block_seq) || 0))
                      const prevSeq =
                        idx > 0
                          ? Math.max(
                              0,
                              Math.floor(Number(inStockDraftItems[idx - 1].block_seq) || 0),
                            )
                          : -1
                      const isBlockStart = seq > 0 && seq !== prevSeq
                      return (
                        <Fragment key={it.id}>
                          {isBlockStart && (
                            <div
                              className="flex items-center gap-2 py-1"
                              role="separator"
                              aria-label={`Início do Bloco ${seq} da maleta`}
                            >
                              <span className="h-px flex-1 bg-[#C6A664]/60" />
                              <span className="text-[10px] font-bold uppercase tracking-wide text-[#7A5C2E] bg-[#F3EAD8] border border-[#C6A664]/50 rounded-full px-2.5 py-0.5 whitespace-nowrap">
                                {blockDividerLabel(
                                  seq,
                                  inStockDraftItems
                                    .filter((x) => Math.floor(Number(x.block_seq) || 0) === seq)
                                    .reduce((acc, x) => acc + x.quantity, 0),
                                )}
                              </span>
                              <span className="h-px flex-1 bg-[#C6A664]/60" />
                            </div>
                          )}
                          <div className="flex items-center justify-between gap-2.5 p-2.5 rounded-lg bg-[#FDFBF7] border border-[#E5DFD5]/80 text-xs">
                            {renderPhoto(
                              it.product,
                              it.product.description || it.product.nome_produto || 'Joia',
                            )}
                            <div className="min-w-0 flex-1">
                              <p className="font-semibold text-[#2D2A26] truncate">
                                {getProductFullName(it.product) ||
                                  it.product.description ||
                                  it.product.nome_produto}
                              </p>
                              <p className="text-[11px] text-[#6B655E] flex items-center gap-1.5 flex-wrap">
                                <span className="font-mono font-bold text-[#7A5C2E]">
                                  {it.product.code}
                                  {it.product.variacao ? ` — ${it.product.variacao}` : ''}
                                </span>
                                <span>•</span>
                                <span>{formatCurrency(it.selling_price)}/un</span>
                              </p>
                              <CategoryLine product={it.product} names={categoryNames} />
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <input
                                type="number"
                                min="1"
                                max={currentStock[it.product.id] ?? it.product.quantity}
                                value={it.quantity}
                                onChange={(e) =>
                                  void changeDraftQty(it.id, parseInt(e.target.value, 10) || 1)
                                }
                                className="w-12 h-7 text-center rounded border border-[#E5DFD5] text-xs font-bold bg-white"
                                aria-label={`Quantidade de ${it.product.code}`}
                              />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                onClick={() => void removeDraftItem(it.id)}
                                className="h-7 w-7 text-[#B3261E] hover:bg-[#B3261E]/10"
                                aria-label={`Remover ${it.product.code} da maleta`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </div>
                        </Fragment>
                      )
                    })}
                  </div>
                </>
              )}

              {/* Prazo de devolução da maleta (v0.0.387) */}
              <div>
                <Label htmlFor="return-deadline" className="text-xs text-[#6B655E]">
                  Prazo de devolução:
                </Label>
                <Input
                  id="return-deadline"
                  type="date"
                  value={returnDeadline}
                  onChange={(e) => setReturnDeadline(e.target.value)}
                  min={todayLocalIsoDate()}
                  className="text-xs mt-1"
                />
              </div>

              <div className="p-3 bg-[#F3EAD8]/40 rounded-xl border border-[#C6A664]/40 space-y-1 text-xs">
                <div className="flex justify-between text-[#6B655E]">
                  <span>Total de Peças:</span>
                  <strong className="text-[#2D2A26]">{totalPieces} peças</strong>
                </div>
                <div className="flex justify-between text-[#6B655E]">
                  <span>Valor Total da Entrega:</span>
                  <strong className="text-[#7A5C2E] font-bold text-sm">
                    {formatCurrency(totalValue)}
                  </strong>
                </div>
                {returnDeadline ? (
                  <div className="flex justify-between text-[#6B655E]">
                    <span>Prazo de Devolução:</span>
                    <strong className="text-[#2D2A26]">{formatDate(returnDeadline)}</strong>
                  </div>
                ) : null}
              </div>

              <div>
                <Label className="text-xs text-[#6B655E]">Observações da entrega:</Label>
                <Input
                  placeholder="Ex: Entregue no estojo de veludo, kit inicial..."
                  value={deliveryNotes}
                  onChange={(e) => setDeliveryNotes(e.target.value)}
                  className="text-xs mt-1"
                  aria-label="Observações da entrega"
                />
              </div>

              <Button
                onClick={() => void handleConfirmDelivery()}
                disabled={isSubmittingDelivery || inStockDraftItems.length === 0}
                className="w-full bg-[#7A5C2E] hover:bg-[#634923] text-white font-medium text-xs h-10 shadow-sm"
              >
                {isSubmittingDelivery ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> Transferindo Estoque...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4" /> Confirmar Entrega e Baixar do Estoque Geral
                  </>
                )}
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Destaque "repetido" (clique em peça já incluída): overlay central com
          fundo desfocado por 3 segundos (Esc ou clique fora fecham antes). */}
      {repeatNotice && (
        <div
          ref={repeatNoticeRef}
          tabIndex={-1}
          role="alert"
          aria-live="assertive"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-md motion-reduce:backdrop-blur-none outline-none"
          onClick={() => setRepeatNotice(null)}
        >
          <div
            className="rounded-2xl border-2 border-amber-400 bg-white/95 shadow-2xl px-6 py-5 max-w-sm mx-4 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-center gap-2 mb-1.5">
              <AlertTriangle className="h-5 w-5 text-amber-600" />
              <span className="font-serif text-base font-bold text-[#2D2A26]">
                Peça já está na maleta
              </span>
            </div>
            <p className="text-sm text-[#6B655E]">
              <span className="font-mono font-bold text-[#7A5C2E]">{repeatNotice.code}</span>
              {' — '}
              {repeatNotice.description || repeatNotice.nome_produto || 'Peça'} já foi adicionada à
              lista. A quantidade foi aumentada em 1.
            </p>
          </div>
        </div>
      )}

      <ImageLightbox
        open={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
        photos={lightboxPhotos}
        initialIndex={lightboxIndex}
        title={lightboxTitle}
      />

      {cameraOpen && (
        <BarcodeScannerModal
          onClose={() => setCameraOpen(false)}
          onScan={handleCameraScan}
          originTitle="Montagem da Maleta"
        />
      )}

      <ConferenceModal
        open={conferenceOpen}
        onClose={() => setConferenceOpen(false)}
        resellerId={resellerId}
        draftItems={inStockDraftItems}
      />
    </div>
  )
}
