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

export default function ResellerDeliveryPage() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { user } = useAuth()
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

  // Retorno sonoro da leitura (por usuário, salvo no localStorage)
  const { audioMode, audioModeRef, changeAudioMode: handleAudioModeChange } = useScanAudio(user?.id)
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

  useEffect(() => {
    let cancelled = false
    if (!resellerId) {
      setIsLoadingContext(false)
      setIsLoadingDraft(false)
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
      try {
        const drafts = await deliveryDraftService.list(resellerId)
        loadedDrafts = drafts
        draftLoaded = true
        if (!cancelled) setDraftItems(drafts)
      } catch {
        if (!cancelled) toast.error('Não foi possível carregar o rascunho salvo da maleta.')
      } finally {
        if (!cancelled) setIsLoadingDraft(false)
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
          const recs = await deliveryBlocksService.consolidate(resellerId, draftIds)
          if (!cancelled) setBlockRecords(recs)
        } else {
          const recs = await deliveryBlocksService.listRecords(resellerId)
          if (!cancelled) setBlockRecords(recs)
        }
      } catch (err) {
        console.error('Erro ao carregar/consistir blocos da maleta:', err)
        if (!cancelled) toast.error('Não foi possível carregar os blocos salvos desta maleta.')
      }
      await loadAvailableProducts()
    })()
    return () => {
      cancelled = true
    }
  }, [resellerId, loadAvailableProducts])

  // ---------------------------------------------------------------------
  // Inclusão de produto na maleta (persiste no PocketBase na hora)
  // ---------------------------------------------------------------------
  const addProductToBasket = useCallback(
    async (prod: Product, targetBlock: number | null): Promise<boolean> => {
      if (!resellerId) return false
      const existing = draftItems.find((it) => isSameBasketProduct(it.product, prod))
      const stockQty = prod.quantity ?? 0
      try {
        if (existing) {
          const newQty = existing.quantity + 1
          if (newQty > stockQty) {
            setScanAlert(
              `Estoque geral possui apenas ${stockQty} unidade(s) de "${prod.code}". Não é possível adicionar mais.`,
            )
            return false
          }
          setDraftItems((prev) =>
            prev.map((it) => (it.id === existing.id ? { ...it, quantity: newQty } : it)),
          )
          await deliveryDraftService.updateQuantity(existing.id, newQty)
          toast.success(`+1 — ${prod.code} (${newQty} na maleta)`)
        } else {
          if (stockQty <= 0) {
            setScanAlert(
              `Peça "${prod.code} — ${prod.description || prod.nome_produto}" sem saldo disponível no estoque geral (0 unidades).`,
            )
            return false
          }
          const item = await deliveryDraftService.add(resellerId, prod, 1, prod.selling_price || 0)
          // Sempre no TOPO da lista (mais recente primeiro)
          setDraftItems((prev) => [item, ...prev])
          toast.success(`Adicionada à maleta: ${prod.code}`)
        }
        if (targetBlock !== null) {
          // A peça lida entra NAQUELE bloco (lista de IDs no registro do bloco).
          try {
            await deliveryBlocksService.addItemToBlock(resellerId, targetBlock, prod.id)
            setBlockRecords(await deliveryBlocksService.listRecords(resellerId))
          } catch (err) {
            console.error('Erro ao adicionar a peça ao bloco:', err)
            toast.error('A peça entrou na maleta, mas falhou ao entrar no bloco. Tente reler.')
          }
        }
        setScanAlert(null)
        return true
      } catch (err) {
        console.error('Erro ao persistir item da maleta:', err)
        toast.error('Falha ao salvar o item no PocketBase. Tente novamente.')
        return false
      }
    },
    [draftItems, resellerId],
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
    const maxQty = item.product.quantity ?? qty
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
            void playScanFeedback(audioModeRef.current, 'notFound', code)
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
          void playScanFeedback(audioModeRef.current, 'failed', code)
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
            void playScanFeedback(audioModeRef.current, 'failed', code)
            soundPlayed = true
            return false
          }
        }
        if (!found) {
          setScanAlert(`Código "${code}" não encontrado no cadastro de produtos.`)
          void playScanFeedback(audioModeRef.current, 'notFound', code)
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
          void playScanFeedback(audioModeRef.current, 'failed', code)
          soundPlayed = true
          return false
        }
        const added = await addProductToBasket(found, targetBlockRef.current)
        setTargetBlockIndex(null)
        if (!soundPlayed) {
          void playScanFeedback(
            audioModeRef.current,
            added ? 'ok' : 'failed',
            code,
            added ? found : undefined,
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
        void playScanFeedback(audioModeRef.current, 'notFound', code)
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
  const totalPieces = useMemo(
    () => draftItems.reduce((acc, it) => acc + it.quantity, 0),
    [draftItems],
  )
  const totalValue = useMemo(
    () => draftItems.reduce((acc, it) => acc + it.quantity * it.selling_price, 0),
    [draftItems],
  )
  const handQty = useMemo(() => stockItems.reduce((acc, it) => acc + it.quantity, 0), [stockItems])

  const handleConfirmDelivery = async () => {
    if (!resellerId || draftItems.length === 0) return
    setIsSubmittingDelivery(true)
    try {
      // Retrato dos blocos (seq + IDs das peças) gravado NA maleta cadastrada,
      // antes de os registros de bloco serem apagados na confirmação.
      const blockRecords = await deliveryBlocksService.listRecords(resellerId)
      const blocksSnapshot = buildDeliveryBlocksSnapshotFromRecords(blockRecords)
      const delivery = await resellerStockService.createDelivery({
        reseller_id: resellerId,
        items: draftItems.map((it) => ({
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
  const blocksSummary = (
    <div
      className="rounded-xl border border-[#C6A664]/60 overflow-x-auto text-[11px] max-w-full"
      aria-label="Totais por bloco"
    >
      <table className="border-collapse">
        <thead>
          <tr className="bg-[#F3EAD8]">
            <th
              colSpan={Math.max(1, blocksState.closedBlocks.length)}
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
            {hasBlocks ? (
              blocksState.closedBlocks.map((pieces, idx) => (
                <th
                  key={`block-${idx}-${pieces}`}
                  className="px-3 py-1 text-center text-[#2D2A26] font-semibold border-b border-t border-[#C6A664]/40 whitespace-nowrap"
                >
                  bloco {idx + 1}
                </th>
              ))
            ) : (
              <th className="px-3 py-1 text-center text-[#8C8275] font-normal border-b border-t border-[#C6A664]/40">
                —
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          <tr>
            {hasBlocks ? (
              blocksState.closedBlocks.map((pieces, idx) => (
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
              ))
            ) : (
              <td className="px-3 py-1 text-center text-[#8C8275] border-t border-[#C6A664]/40">
                nenhuma peça separada
              </td>
            )}
            <td className="px-3 py-1 text-center font-bold text-[#7A5C2E] bg-[#FDFBF7] border-l border-t border-[#C6A664]/40 whitespace-nowrap">
              {closedTotal} peça(s)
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
      <ScanAudioSelector value={audioMode} onChange={handleAudioModeChange} />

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
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setConferenceOpen(true)}
                  className="border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] text-xs h-9 shrink-0"
                >
                  <ClipboardCheck className="h-4 w-4" /> Conferência
                </Button>
                {blocksSummary}
              </div>

              {isLoadingDraft ? (
                <div className="py-8 flex items-center justify-center text-xs text-[#8C8275] gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> Carregando rascunho salvo...
                </div>
              ) : draftItems.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#8C8275]">
                  Nenhuma peça adicionada à maleta ainda. Dispare o leitor ou toque em
                  &ldquo;Adicionar&rdquo;.
                </div>
              ) : (
                <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                  {draftItems.map((it, idx) => {
                    // Blocos mais recentes ficam no TOPO da lista (mais recente primeiro)
                    const loc = locateBlockForItem(blockRecords, draftItems, idx)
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
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <input
                              type="number"
                              min="1"
                              max={it.product.quantity}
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
                disabled={isSubmittingDelivery || draftItems.length === 0}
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
        draftItems={draftItems}
      />
    </div>
  )
}
