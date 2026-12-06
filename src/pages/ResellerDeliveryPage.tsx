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
  buildBlocksState,
  deliveryBlocksService,
  locateBlockForItem,
  BlockRecord,
  DeliveryBlocksState,
} from '@/services/deliveryBlocksService'
import { buildDeliveryBlocksSnapshotFromRecords } from '@/lib/blocksSnapshot'
import { deliveryDraftService, DraftBasketItem } from '@/services/deliveryDraftService'
import { ConferenceModal } from '@/components/resellers/ConferenceModal'
import { BarcodeScannerModal } from '@/components/pos/BarcodeScannerModal'
import { resellerStockService } from '@/services/resellerStockService'
import { productService } from '@/services/productService'
import { formatCurrency, getFileUrl, getProductDisplayPhoto } from '@/lib/formatters'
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
 * - Itens adicionados vão sempre para o TOPO da lista (mais recente primeiro).
 * - Rascunho persistido no PocketBase em tempo real (coleção reseller_delivery_drafts,
 *   um registro por item) — sem botão salvar; abrir em outro dispositivo mostra a lista.
 * - Leitor de código de barras global (fase capture): lê sem precisar de foco no campo,
 *   limpa o valor anterior e inclui o produto automaticamente.
 * - Fotos com zoom (lightbox) no estoque e na lista da maleta.
 * - Blocos: cada bloco guarda a LISTA de peças (IDs dos produtos). Clicar em um
 *   bloco direciona a próxima leitura para ele; na confirmação, o retrato dos
 *   blocos (seq + IDs) é gravado na maleta (reseller_deliveries.blocks_snapshot)
 *   e impresso no Termo de Recebimento.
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

/** Rótulo da divisória do bloco, ex.: "Bloco 1 — 9 peças".
 */
function blockDividerLabel(blockIndex: number, pieces: number): string {
  return `Bloco ${blockIndex + 1} — ${pieces} peça${pieces === 1 ? '' : 's'}`
}

/** Soma das peças dos blocos já fechados. */
function countClosedBlockPieces(state: DeliveryBlocksState): number {
  return state.closedBlocks.reduce((acc, n) => acc + n, 0)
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

  const [reseller, setReseller] = useState<Reseller | null>(null)
  const [isLoadingContext, setIsLoadingContext] = useState(true)
  const [contextError, setContextError] = useState<string | null>(null)

  // Estoque geral disponível (picker) + estoque já em posse da revendedora
  const [availableProducts, setAvailableProducts] = useState<Product[]>([])
  const [productSearch, setProductSearch] = useState('')
  const [stockItems, setStockItems] = useState<ResellerStockItem[]>([])

  // Maleta (rascunho no PocketBase) — mais recente primeiro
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

  // Blocos visuais da montagem ("Separar Bloco") — persistidos no PocketBase.
  // Guardamos os REGISTROS brutos e derivamos o estado exibido deles (v0.0.338).
  const [blockRecords, setBlockRecords] = useState<BlockRecord[]>([])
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

  // IDs das peças reais da maleta (uma entrada por unidade) + estado derivado
  // dos registros de bloco (fonte única: blockRecords).
  const draftItemIds = useMemo(
    () => draftItems.flatMap((it) => Array<string>(it.quantity).fill(it.product.id)),
    [draftItems],
  )
  const blocksState = useMemo(
    () => buildBlocksState(blockRecords, draftItemIds),
    [blockRecords, draftItemIds],
  )

  // Retorno sonoro da leitura (por usuário, salvo no localStorage) — aquece a
  // lista de vozes na montagem (voz feminina pt-BR já na 1ª leitura da sessão).
  const {
    audioFlags,
    audioFlagsRef,
    changeAudioFlags: handleAudioFlagsChange,
  } = useScanAudio(user?.id)
  const fetchCategoryForProduct = useCallback(async (product: Product) => {
    const local = categoryNamesRef.current[product.id] || resolveStockTypeMaterialNames(product)
    if (local.tipo || local.material) return local
    const hasLinks = (product as unknown as { expand?: Record<string, unknown> }).expand?.[
      'product_category_links(product)'
    ]
    if (hasLinks) return local
    try {
      const category = await fetchStockTypeMaterialNames(product.id)
      setCategoryNames((prev) => ({ ...prev, [product.id]: category! }))
      return category
    } catch {
      return local
    }
  }, [])
  // Bloco alvo da leitura: índice do bloco fechado clicado (ou null = fluxo normal)
  const [targetBlockIndex, setTargetBlockIndex] = useState<number | null>(null)
  const targetBlockRef = useRef<number | null>(null)
  targetBlockRef.current = targetBlockIndex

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

  // v0.0.340 — Fix 2: carrega o rascunho já ORDENADO de forma coerente com as
  // piece_ids dos blocos: a peça direcionada (foco) a um bloco antigo fica
  // DENTRO da fronteira do bloco dela, sem divisor fantasma e sem a
  // contradição posição-física vs. pertença por piece_ids ao reabrir a página.
  const orderDraftsByBlocks = useCallback(
    (drafts: DraftBasketItem[], records: BlockRecord[]): DraftBasketItem[] => {
      if (records.length === 0) return drafts
      // IDs de peça na ordem dos blocos (bloco mais antigo primeiro — mesma
      // ordem em que os blocos aparecem na lista, que é "mais recente no topo").
      const order: string[] = []
      const blockIdSet = new Set<string>()
      for (const rec of records.slice().reverse()) {
        for (const pid of rec.piece_ids || []) {
          order.push(pid)
          blockIdSet.add(pid)
        }
      }
      // Resto (peças fora de bloco, ainda não separadas): mais recentes primeiro.
      const rest: string[] = []
      const seenRest = new Set<string>()
      for (const it of drafts) {
        for (let i = 0; i < it.quantity; i++) {
          const pid = it.product.id
          if (!blockIdSet.has(pid) && !seenRest.has(pid)) {
            rest.push(pid)
            seenRest.add(pid)
          }
        }
      }
      const fullOrder = [...order, ...rest]
      const rank = new Map<string, number>()
      fullOrder.forEach((pid, i) => rank.set(pid, i))
      const rankOf = (it: DraftBasketItem) => rank.get(it.product.id) ?? fullOrder.length
      return drafts.slice().sort((a, b) => rankOf(a) - rankOf(b))
    },
    [],
  )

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
      // Rascunho (peças reais da maleta) — carregado ANTES da rotina de
      // consistência dos blocos, que depende das peças para cruzar pertenças.
      let draftLoaded = false
      let loadedDrafts: DraftBasketItem[] = []
      let loadedRecords: BlockRecord[] = []
      try {
        const drafts = await deliveryDraftService.list(resellerId)
        loadedDrafts = drafts
        draftLoaded = true
      } catch {
        if (!cancelled) toast.error('Não foi possível carregar o rascunho salvo da maleta.')
      }
      // Rotina de consistência (v0.0.339): roda SEMPRE na abertura da maleta.
      // Aparar/remove blocos inconsistentes (IDs que não existem mais nas peças
      // reais, "0 peça(s)" fantasma, legado sem correspondência) e renumera os
      // restantes — NUNCA apaga o rascunho em si. Só roda com o rascunho
      // carregado: falha de rede no rascunho não pode limpar blocos válidos.
      try {
        if (draftLoaded) {
          const draftIds = loadedDrafts.flatMap((it) =>
            Array<string>(it.quantity).fill(it.product.id),
          )
          loadedRecords = await deliveryBlocksService.consolidate(resellerId, draftIds)
        } else {
          loadedRecords = await deliveryBlocksService.listRecords(resellerId)
        }
        if (!cancelled) setBlockRecords(loadedRecords)
      } catch (err) {
        console.error('Erro ao carregar/consistir blocos da maleta:', err)
        if (!cancelled) toast.error('Não foi possível carregar os blocos salvos desta maleta.')
      }
      // Fix 2: aplica a ordem coerente com os blocos (só se o rascunho carregou
      // — nunca reordena sobre uma carga falha).
      if (draftLoaded && !cancelled) {
        setDraftItems(orderDraftsByBlocks(loadedDrafts, loadedRecords))
        setIsLoadingDraft(false)
        void refreshCurrentStock(loadedDrafts)
      } else if (!cancelled) {
        setIsLoadingDraft(false)
      }
      await loadAvailableProducts()
      if (!cancelled) setIsInitializing(false)
    })()
    return () => {
      cancelled = true
    }
  }, [resellerId, loadAvailableProducts, orderDraftsByBlocks, refreshCurrentStock])

  // ---------------------------------------------------------------------
  // Inclusão de produto na maleta (persiste no PocketBase na hora)
  // ---------------------------------------------------------------------
  // Retorna 'added' (nova peça), 'incremented' (repetida, +1) ou 'failed'.
  // viaScan: leitura (USB/câmera/digitação) — o destaque visual de "repetido"
  // (fundo desfocado 3s) fica só para o clique no botão Adicionar.
  const addProductToBasket = useCallback(
    async (
      prod: Product,
      targetBlock: number | null,
      viaScan = false,
    ): Promise<'added' | 'incremented' | 'failed'> => {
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
          await deliveryDraftService.updateQuantity(existing.id, newQty)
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
          const item = await deliveryDraftService.add(resellerId, prod, 1, prod.selling_price || 0)
          // Fix 2 (v0.0.340): peça direcionada a um bloco (foco) entra DENTRO da
          // fronteira do bloco dela (mantendo os blocos contíguos); peça sem
          // bloco-alvo vai para o TOPO, acima de todos os blocos fechados.
          setDraftItems((prev) => {
            if (targetBlock === null) return [item, ...prev]
            // Índice do ÚLTIMO item do bloco alvo na lista atual (blocos são
            // contíguos; se ainda não houver fronteira visível, cai no topo).
            const seq = blockRecords.slice().reverse()[targetBlock]?.piece_ids || []
            let lastIdx = -1
            for (let i = 0; i < prev.length; i++) {
              const inTarget = prev[i].quantity > 0 && seq.includes(prev[i].product.id)
              if (inTarget) lastIdx = i
              else if (lastIdx >= 0) break // fim da fronteira contígua do bloco
            }
            if (lastIdx < 0) return [item, ...prev]
            return [...prev.slice(0, lastIdx + 1), item, ...prev.slice(lastIdx + 1)]
          })
          // Estoque atual fica conhecido na hora (evita max velho no campo de qtd)
          setCurrentStock((prev) => ({ ...prev, [prod.id]: stockQty }))
          toast.success(`Adicionada à maleta: ${prod.code}`)
        }
        if (targetBlock !== null) {
          // A peça lida entra NAQUELE bloco (lista de IDs no registro do bloco).
          try {
            await deliveryBlocksService.addItemToBlock(resellerId, targetBlock, prod.id)
            const recs = await deliveryBlocksService.listRecords(resellerId)
            setBlockRecords(recs)
            // Reordena a lista para ficar coerente com as piece_ids dos blocos
            // (a fronteira do bloco alvo ganhou a nova peça sem divisor extra).
            setDraftItems((prev) => orderDraftsByBlocks(prev, recs))
          } catch (err) {
            console.error('Erro ao adicionar a peça ao bloco:', err)
            toast.error('A peça entrou na maleta, mas falhou ao entrar no bloco. Tente reler.')
          }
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
    [draftItems, resellerId, blockRecords, orderDraftsByBlocks, ensureCategoryNames],
  )

  // ---------------------------------------------------------------------
  // Blocos acompanham as peças: remover da maleta tira do bloco também
  // ---------------------------------------------------------------------
  const syncBlocksAfterRemoval = useCallback(
    async (productId: string, removedQty: number, itemIndex: number) => {
      if (!resellerId || blocksState.closedBlocks.length === 0) return
      try {
        const loc = locateBlockForItem(blockRecords, draftItems, itemIndex)
        if (loc.blockIndex === null) return
        await deliveryBlocksService.removeItemPiece(
          resellerId,
          loc.blockIndex,
          productId,
          draftItemIds,
        )
        setBlockRecords(await deliveryBlocksService.listRecords(resellerId))
      } catch (err) {
        console.error('Erro ao atualizar o bloco após remoção da peça:', err)
        toast.error('A peça saiu da maleta, mas falhou ao atualizar o bloco no PocketBase.')
      }
    },
    [blocksState, blockRecords, resellerId, draftItems, draftItemIds],
  )

  const removeDraftItem = async (draftId: string) => {
    const removedIndex = draftItems.findIndex((it) => it.id === draftId)
    if (removedIndex < 0) return
    const removed = draftItems[removedIndex]
    setDraftItems((prev) => prev.filter((it) => it.id !== draftId))
    try {
      await deliveryDraftService.remove(draftId)
      await syncBlocksAfterRemoval(removed.product?.id || '', removed.quantity, removedIndex)
    } catch {
      toast.error('Falha ao remover o item do rascunho salvo.')
      if (removed) setDraftItems((prev) => [removed, ...prev.filter((it) => it.id !== draftId)])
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
      await deliveryDraftService.updateQuantity(draftId, safeQty)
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
        const result = await addProductToBasket(found, targetBlockRef.current, true)
        const added = result !== 'failed'
        setTargetBlockIndex(null)
        if (!soundPlayed) {
          // Categoria igual ao /estoque na voz (não a primeira categoria do link,
          // que pode ser o metal): busca no cliente quando o produto vem sem expand.
          // Buscada quando o switch "Categoria e nome" OU "Valor" está ligado (a
          // fala de valor usa found apenas; a categoria só entra na voz de nome).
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
    [availableProducts, addProductToBasket],
  )

  // Marca o bloco-alvo da próxima leitura (USB, câmera ou digitação):
  // o cartão do bloco no quadro de totais é clicável e a peça lida a seguir
  // entra naquele bloco (ver addProductToBasket / processScan).
  const handleBlockCardClick = useCallback((blockIndex: number) => {
    setTargetBlockIndex((current) => (current === blockIndex ? null : blockIndex))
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
      return { inStockDraftItems: draftItems, outOfStockDraftItems: [] as DraftBasketItem[] }
    }
    const inStock: DraftBasketItem[] = []
    const outOfStock: DraftBasketItem[] = []
    for (const it of draftItems) {
      const cur = currentStock[it.product.id]
      if (cur !== undefined && cur <= 0) outOfStock.push(it)
      else inStock.push(it)
    }
    return { inStockDraftItems: inStock, outOfStockDraftItems: outOfStock }
  }, [draftItems, currentStock])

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
      // antes de os registros de bloco serem apagados na confirmação.
      const blockRecords = await deliveryBlocksService.listRecords(resellerId)
      const blocksSnapshot = buildDeliveryBlocksSnapshotFromRecords(blockRecords)
      const delivery = await resellerStockService.createDelivery({
        reseller_id: resellerId,
        items: inStockDraftItems.map((it) => ({
          product_id: it.product.id,
          quantity: it.quantity,
          selling_price: it.selling_price,
        })),
        notes: deliveryNotes.trim() || undefined,
      })
      const deliveryId = delivery?.delivery_id
      if (deliveryId && blocksSnapshot.length > 0) {
        try {
          await pb
            .collection('reseller_deliveries')
            .update(deliveryId, { blocks_snapshot: blocksSnapshot })
        } catch (err) {
          console.error('Erro ao gravar o retrato dos blocos na maleta:', err)
          toast.error('Entrega confirmada, mas o retrato dos blocos não ficou gravado na maleta.')
        }
      }
      await deliveryDraftService.clear(resellerId)
      await deliveryBlocksService.clear(resellerId)
      setDraftItems([])
      setBlockRecords([])
      setDeliveryNotes('')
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
  // "Separar Bloco": fecha um bloco com as peças lançadas desde o último corte
  // ---------------------------------------------------------------------
  const handleSeparateBlock = async () => {
    if (!resellerId || isCreatingBlock) return
    const piecesSinceLastCut = totalPieces - countClosedBlockPieces(blocksState)
    if (piecesSinceLastCut <= 0) {
      toast.error('Nenhuma peça lançada desde o último bloco para separar.')
      return
    }
    setIsCreatingBlock(true)
    try {
      // O bloco nasce com a LISTA de IDs das peças lançadas desde o último corte
      // (em ordem: mais antigas primeiro, como foram lidas na maleta).
      const pieceIds = draftItems
        .slice()
        .reverse()
        .flatMap((it) => Array<string>(it.quantity).fill(it.product.id))
      await deliveryBlocksService.addBlock(resellerId, pieceIds)
      setBlockRecords(await deliveryBlocksService.listRecords(resellerId))
      toast.success(
        `Bloco #${blocksState.closedBlocks.length + 1} separado com ${pieceIds.length} peça(s). Clique no bloco para ler peças nele.`,
      )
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
  const openBlockIndex = blocksState.closedBlocks.length // 0-based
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
                key={`block-open-${openBlockIndex}`}
                title="Bloco em aberto — peças desde o último 'Separar Bloco'"
                className="px-3 py-1 text-center text-[#8C8275] font-semibold border-b border-t border-dashed border-[#C6A664]/40 whitespace-nowrap"
              >
                bloco {openBlockIndex + 1} *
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
                  onClick={() => handleBlockCardClick(idx)}
                  aria-pressed={targetBlockIndex === idx}
                  aria-label={`Ler próximas peças no bloco ${idx + 1} (${pieces} peça(s))`}
                  className={`w-full h-full px-3 py-1 text-center text-[#2D2A26] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A5C2E] ${
                    targetBlockIndex === idx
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
                  onClick={() => setTargetBlockIndex(null)}
                  aria-pressed={targetBlockIndex === null}
                  aria-label={`Ler próximas peças no bloco em aberto ${openBlockIndex + 1} (${openBlockPieces} peça(s))`}
                  title="Bloco em aberto — leitura normal, sem bloco-alvo"
                  className={`w-full h-full px-3 py-1 text-center text-[#2D2A26] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A5C2E] ${
                    targetBlockIndex === null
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
                      onClick={() => void addProductToBasket(prod, targetBlockRef.current)}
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

        {/* Coluna direita: MALETA (mais recente primeiro, salva no PocketBase) */}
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
                qualquer dispositivo desta revendedora.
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
                      // Blocos mais recentes ficam no TOPO da lista (mais recente primeiro)
                      const loc = locateBlockForItem(blockRecords, inStockDraftItems, idx)
                      const blockPieces =
                        loc.blockIndex !== null ? blocksState.closedBlocks[loc.blockIndex] : null
                      const isBlockStart =
                        blockPieces !== null &&
                        (idx === 0 ||
                          locateBlockForItem(blockRecords, draftItems, idx - 1).blockIndex !==
                            loc.blockIndex)
                      return (
                        <Fragment key={it.id}>
                          {isBlockStart && (
                            <div
                              className="flex items-center gap-2 py-1"
                              role="separator"
                              aria-label={`Início do ${blockDividerLabel(loc.blockIndex!, blockPieces!)} da maleta`}
                            >
                              <span className="h-px flex-1 bg-[#C6A664]/60" />
                              <span className="text-[10px] font-bold uppercase tracking-wide text-[#7A5C2E] bg-[#F3EAD8] border border-[#C6A664]/50 rounded-full px-2.5 py-0.5 whitespace-nowrap">
                                {blockDividerLabel(loc.blockIndex!, blockPieces!)}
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
