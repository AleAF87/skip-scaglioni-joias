import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import {
  Printer,
  Plus,
  Trash2,
  ScanLine,
  Search,
  Upload,
  Tags,
  PackageOpen,
  Check,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import { productService } from '@/services/productService'
import { Product } from '@/types'
import { formatDate, formatDateTime, formatCurrency } from '@/lib/formatters'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { toast } from '@/hooks/use-toast'
import {
  PrintQueueItem,
  LabelPrintModal,
  ManualOffsets,
  ZERO_OFFSETS,
} from '@/components/LabelPrintModal'
import {
  LabelCalibrationSettings,
  loadCalibration,
  saveCalibration,
  clearCalibration,
} from '@/components/labels/LabelCalibrationSettings'
import { LABEL_TEMPLATES, LabelTemplateModel } from '@/types/labels'
import {
  LabelContentOptions,
  getProductFullName,
  getProductVariationBadge,
} from '@/types/labelContent'
import { getProductBarcodeValue } from '@/lib/barcodeSearch'
import { getProductDisplayPhoto, getFileUrl } from '@/lib/formatters'
import { ImageLightbox } from '@/components/ImageLightbox'
import { useAuth } from '@/contexts/AuthContext'
import { BarcodeScannerModal } from '@/components/pos/BarcodeScannerModal'
import { BarcodeBatchUploadModal } from '@/components/labels/BarcodeBatchUploadModal'
import { MatchResult } from '@/lib/barcodeBatchMatcher'
import {
  labelDraftService,
  LabelDraftItem,
  LabelHistoryPayload,
  DraftOwnerSummary,
} from '@/services/labelDraftService'
import { History, ZoomIn, FolderOpen, Users, ImageIcon, RefreshCw } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

// Categoria principal do produto (primeiro link com categoria expandida).
function productCategoryName(p: Product): string {
  const links = p.expand?.['product_category_links(product)'] || []
  return links.find((l) => l.expand?.category?.name)?.expand?.category?.name?.trim() || '—'
}

/**
 * Geração de Etiquetas (v0.0.273 — EBF23 com "Ajustes avançados de impressão":
 * 4 campos em mm somados aos valores-base, persistidos por navegador via
 * localStorage ("label-print-calibration-EBF23"), folha de calibração com as
 * 40 posições numeradas e aviso de papel CARTA na impressão).
 * v0.0.266 — tabela 'Produtos encontrados' paginada em 10 linhas por página,
 * com coluna 'Data de cadastro', categoria e variação.
 * Regras consolidadas:
 * - Produto adicionado entra no TOPO da fila; etiqueta em branco entra no FINAL.
 * - Produto JÁ PRESENTE na fila: botão VERDE "Adicionado" DESABILITADO (como no
 *   gabarito original: btn-success → btn-primary "Adicionado") e o clique NÃO
 *   duplica; vale também para o upload em lote (sem repetidos). Remoção apenas
 *   pela fila.
 * - Leitor de código: igual ao PDV — lê sem campo selecionado, apaga o valor
 *   anterior e preenche o novo; Enter aciona resolveBarcode (inclusive variação).
 * - Contagem de ETIQUETAS soma a quantidade de cada item da fila (não o nº de
 *   itens): "N etiquetas · M preenchidas · K vazias".
 * - Quadro "Dados e configuração de impressão" ENTRE a tabela e a fila, com a
 *   contagem, as 3 opções de impressão (cada uma em sua linha), o gabarito e os
 *   botões 'Etiqueta em branco' e 'Imprimir fila'.
 * - Tabela 'Produtos encontrados' pagina LOCALMENTE (10 por página) sobre os
 *   50 resultados do servidor; colunas: Código, Nome, Categoria, Variação,
 *   Estoque atual, Valor unitário, Data de cadastro e Ação.
 * - Impressão via LabelPrintModal (ordem e geometria de folha intocadas).
 * - v0.0.306: fila em rascunho persistente no PocketBase (labelDraftService /
 *   coleção label_generation_records, kind='draft'), gravada automaticamente a
 *   cada inclusão/remoção/edição de quantidade, sem botão, no mesmo modelo da
 *   maleta (deliveryDraftService). As 3 opções de conteúdo (código, nome/
 *   categoria, preço) iniciam MARCADAS.
 * - v0.0.308: rascunho NÃO carrega sozinho ao abrir a página (duas pessoas na
 *   página ao mesmo tempo não se atrapalham) — carregar é ação do botão
 *   'Carregar rascunho', que mostra de quem é e quando foi salvo. Qualquer
 *   usuário pode assumir o rascunho: a partir daí as alterações dele vão com
 *   owner = ID DELE (o rascunho do operador original permanece intacto —
 *   regras da coleção liberam list/view p/ autenticados; update/delete só dono).
 * - v0.0.308: coluna de foto na busca e na fila, com ampliação (lightbox).
 * - v0.0.306: histórico das últimas 10 impressões (kind='history') — gravado ao
 *   clicar em 'Imprimir Agora' dentro da prévia, sem duplicar lista idêntica
 *   consecutiva, e listado no card 'Histórico de impressões' da página.
 * - A4349 intocada: grade 7×18, margens 13/8/14/8mm e arte do backup, com o
 *   único padding direito interno de 2,5mm (pedido explícito do usuário).
 */
export default function LabelGenerationPage() {
  // ---------- Fila de impressão ----------
  // Rascunho persistente (PocketBase), mas NÃO carrega sozinho ao abrir a página:
  // carregar é ação do botão 'Carregar rascunho' (duas pessoas na página ao
  // mesmo tempo não se atrapalham).
  const [queue, setQueue] = useState<PrintQueueItem[]>([])
  // v0.0.310: rascunhos POR OPERADOR — a seleção lista um rascunho por dono
  // (nome, data/hora do último salvamento e nº de itens).
  const [draftOwnersOpen, setDraftOwnersOpen] = useState(false)
  const [draftOwners, setDraftOwners] = useState<DraftOwnerSummary[]>([])
  const [draftOwnersLoading, setDraftOwnersLoading] = useState(false)
  const [draftLoading, setDraftLoading] = useState(false) // carregando o escolhido
  const [templateId, setTemplateId] = useState<string>('A4349')
  // Pedido do usuário (item 7): os 3 checkboxes iniciam SEMPRE marcados —
  // o usuário desmarca se não quiser imprimir aquele dado.
  const [contentOptions, setContentOptions] = useState<LabelContentOptions>({
    showCode: true,
    showFullName: true,
    showSellingPrice: true,
  })
  const [printOpen, setPrintOpen] = useState(false)
  const [calibrationOpen, setCalibrationOpen] = useState(false)
  const [historyEntries, setHistoryEntries] = useState<
    Array<{ id: string; payload: LabelHistoryPayload }>
  >([])
  const [historyLoading, setHistoryLoading] = useState(true)
  // seq. monotônico para added_seq — Date.now() pode repetir em cliques rápidos.
  const seqRef = useRef(Date.now())
  const nextSeq = () => {
    seqRef.current += 1
    return seqRef.current
  }

  // ---------- Ajustes avançados de impressão (calibração, EBF23) ----------
  // Offsets manuais SOMADOS aos valores-base do gabarito (0 = sem ajuste).
  // Persistidos por navegador/dispositivo via localStorage na chave
  // "label-print-calibration-<modelo>" (ex.: label-print-calibration-EBF23).
  const [manualOffsets, setManualOffsets] = useState<ManualOffsets>({ ...ZERO_OFFSETS })
  const isEBF23 = templateId === 'EBF23'

  // Ao entrar na página ou trocar de gabarito: carrega a calibração salva
  // neste navegador para o modelo selecionado (ou zeros).
  useEffect(() => {
    setManualOffsets(loadCalibration(templateId))
  }, [templateId])

  const handleSaveCalibration = () => {
    saveCalibration(templateId, manualOffsets)
    toast({ title: `Calibração salva neste navegador (${templateId}).` })
  }

  const handleResetCalibration = () => {
    clearCalibration(templateId)
    setManualOffsets({ ...ZERO_OFFSETS })
    toast({ title: `Calibração restaurada para o padrão (${templateId}).` })
  }

  // ---------- Busca (servidor) ----------
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [results, setResults] = useState<Product[]>([])
  const [totalFound, setTotalFound] = useState(0)
  const [loading, setLoading] = useState(false)
  const [page, setPage] = useState(1)
  const RESULTS_PER_PAGE = 10

  // ---------- Lightbox de fotos (busca e fila) ----------
  const [lightbox, setLightbox] = useState<{
    photos: string[]
    index: number
    title: string
  } | null>(null)
  const openPhotoLightbox = useCallback((photos: string[], index: number, title: string) => {
    if (photos.length === 0) return
    setLightbox({ photos, index, title })
  }, [])

  // Todas as fotos de um produto (image_url + files, na ordem: files primeiro).
  const productPhotoUrls = useCallback((p: Partial<Product> | null | undefined): string[] => {
    if (!p) return []
    const urls: string[] = []
    if (p.photos && p.photos.length > 0 && p.id) {
      for (const f of p.photos) {
        const url = getFileUrl('products', p.id, f)
        if (url) urls.push(url)
      }
    }
    if (p.image_url) urls.push(p.image_url)
    return urls
  }, [])

  // ---------- Leitor / destaque ----------
  const [scannerOpen, setScannerOpen] = useState(false)
  const [highlightedProductId, setHighlightedProductId] = useState<string | null>(null)
  const [scannedVariation, setScannedVariation] = useState<{
    code: string
    variacao: string
    quantity: number
  } | null>(null)

  // ---------- Upload em lote ----------
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchProducts, setBatchProducts] = useState<Product[]>([])
  const [batchLoading, setBatchLoading] = useState(false)

  /** Id local → id do registro no rascunho (para o lote, que grava async). */
  const localIdByProductIdRef = useRef(new Map<string, string>())

  const template: LabelTemplateModel = LABEL_TEMPLATES[templateId] || LABEL_TEMPLATES.A4349

  // ---------- Contadores (ETIQUETAS, não itens: soma a quantity) ----------
  const counts = useMemo(() => {
    let labels = 0
    let filled = 0
    let empty = 0
    for (const item of queue) {
      const qty = Math.max(1, Math.floor(item.quantity || 1))
      labels += qty
      if (item.type === 'empty') empty += qty
      else filled += qty
    }
    return { total: labels, filled, empty }
  }, [queue])

  // Ids de produtos já presentes na fila (qualquer posição/quantidade).
  const queuedProductIds = useMemo(() => {
    const set = new Set<string>()
    for (const item of queue) {
      if (item.type === 'product' && item.productId) set.add(item.productId)
    }
    return set
  }, [queue])

  // ---------- Paginação local da tabela 'Produtos encontrados' (10/página) ----------
  const pageCount = Math.max(1, Math.ceil(results.length / RESULTS_PER_PAGE))
  const safePage = Math.min(page, pageCount)
  const pagedResults = useMemo(
    () => results.slice((safePage - 1) * RESULTS_PER_PAGE, safePage * RESULTS_PER_PAGE),
    [results, safePage],
  )

  const pageNumbersToShow = useMemo(() => {
    const all = Array.from({ length: pageCount }, (_, i) => i + 1)
    if (pageCount <= 5) return all
    const windowStart = Math.min(Math.max(1, safePage - 2), pageCount - 4)
    const window = all.slice(windowStart, windowStart + 5)
    if (!window.includes(1)) {
      return [1, ...(safePage - 2 > 2 ? [-1] : []), ...window]
    }
    if (!window.includes(pageCount)) {
      return [...window, ...(safePage + 2 < pageCount - 1 ? [-1] : []), pageCount]
    }
    return window
  }, [pageCount, safePage])

  // ---------- Busca com debounce (filter no backend) ----------
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 350)
    return () => clearTimeout(t)
  }, [search])

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      setLoading(true)
      try {
        const res = await productService.getProducts({
          search: debouncedSearch || undefined,
          perPage: 50,
          sort: '-created',
        })
        if (!cancelled) {
          setResults(res.items)
          setTotalFound(res.totalItems)
          setPage(1)
        }
      } catch (err) {
        console.error('Erro ao buscar produtos:', err)
        if (!cancelled) {
          setResults([])
          setTotalFound(0)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    run()
    return () => {
      cancelled = true
    }
  }, [debouncedSearch])

  // ---------- Fila: helpers ----------
  const toQueueItem = useCallback(
    (p: Product, qty?: number): PrintQueueItem => {
      const barcodeValue = getProductBarcodeValue(p)
      return {
        id: `local-${p.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        type: 'product',
        productId: p.id,
        code: p.code || barcodeValue,
        barcodeValue,
        skuEcommerce: p.sku_novo || '',
        description: p.description || '',
        fullName: getProductFullName(p),
        price: p.selling_price || 0,
        quantity: qty ?? Math.max(1, p.quantity || 0),
        photo: productPhotoUrls(p)[0]
          ? { url: productPhotoUrls(p)[0], alt: p.code || p.description }
          : undefined,
        ownedByOther: false,
      }
    },
    [productPhotoUrls],
  )

  // Reconstrói um item da fila a partir do snapshot do rascunho (PocketBase).
  const fromDraft = useCallback(
    (d: LabelDraftItem): PrintQueueItem => {
      const p = (d.product_json || {}) as Partial<Product>
      const barcodeValue = getProductBarcodeValue(p as Product)
      return {
        id: d.id, // id do registro do rascunho no PocketBase
        type: 'product',
        productId: p.id || '',
        code: p.code || barcodeValue,
        barcodeValue,
        skuEcommerce: p.sku_novo || '',
        description: p.description || '',
        fullName: getProductFullName(p as Product),
        price: p.selling_price || 0,
        quantity: d.quantity,
        photo: productPhotoUrls(p)[0]
          ? { url: productPhotoUrls(p)[0], alt: p.code || p.description }
          : undefined,
        ownedByOther: d.ownedByOther,
      }
    },
    [productPhotoUrls],
  )

  // ---------- Rascunho persistente (PocketBase, só por botão) ----------
  // Ao abrir: NÃO carrega a fila. v0.0.310: o botão 'Carregar rascunho' abre a
  // seleção com UM RASCUNHO POR OPERADOR (nome, data/hora e nº de itens) —
  // buscada só quando a seleção abre, não na entrada da página. Além disso,
  // carrega o histórico de impressões (kind='history', informativo).
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setDraftChecking(false)
      try {
        const hist = await labelDraftService.listHistory()
        if (!cancelled) setHistoryEntries(hist)
      } catch {
        /* histórico é informativo — falha silenciosa */
      } finally {
        if (!cancelled) setHistoryLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  /** Abre a seleção de rascunhos, listando um por operador. */
  const openDraftOwners = useCallback(async () => {
    setDraftOwnersOpen(true)
    setDraftOwnersLoading(true)
    try {
      const owners = await labelDraftService.draftOwners()
      setDraftOwners(owners)
    } catch (err) {
      console.error('Erro ao listar rascunhos de etiquetas:', err)
      setDraftOwners([])
      toast({ title: 'Não foi possível listar os rascunhos salvos.' })
    } finally {
      setDraftOwnersLoading(false)
    }
  }, [])

  /**
   * Carrega o rascunho do operador ESCOLHIDO na seleção: substitui a fila
   * atual pela lista salva dele. Assumir o rascunho de outro NÃO apaga o
   * original: a partir daí, cada alteração (incluir/remover/quantidade) grava
   * com owner = usuário logado — itens NOVOS viram registros NOVOS dele e
   * edições em itens de outro viram CÓPIA (403 → cópia própria no serviço).
   */
  const handleLoadDraft = useCallback(
    async (owner: DraftOwnerSummary) => {
      setDraftLoading(true)
      try {
        const items = await labelDraftService.listDraftByOwner(owner.ownerId)
        setQueue(items.map(fromDraft))
        setDraftOwnersOpen(false)
        toast({
          title: `Rascunho de ${owner.ownerName} carregado (${items.length} item(ns)). Agora as alterações ficam salvas no SEU rascunho.`,
        })
      } catch (err) {
        console.error('Erro ao carregar rascunho de etiquetas:', err)
        toast({ title: 'Não foi possível carregar o rascunho escolhido.' })
      } finally {
        setDraftLoading(false)
      }
    },
    [fromDraft],
  )

  // Produto vai ao TOPO da fila, com a quantidade = estoque atual.
  // Produto JÁ presente na fila: ignora (não duplica).
  // Persiste no rascunho na hora, sem botão (troca o id local pelo id real).
  const addProductToQueue = useCallback(
    async (p: Product) => {
      if (queuedProductIds.has(p.id)) return
      const localItem = toQueueItem(p)
      setQueue((prev) => [localItem, ...prev])
      toast({ title: `Etiqueta adicionada: ${p.code || p.description}` })
      try {
        const draftId = await labelDraftService.addDraftItem(p.id, p, localItem.quantity, nextSeq())
        setQueue((prev) => prev.map((i) => (i.id === localItem.id ? { ...i, id: draftId } : i)))
      } catch (err) {
        console.error('Erro ao salvar item do rascunho de etiquetas:', err)
        toast({ title: 'Item adicionado à fila, mas falhou ao salvar no rascunho.' })
      }
    },
    [queuedProductIds, toQueueItem],
  )

  // Etiqueta em branco vai ao FINAL da fila (não persiste — só na impressão).
  const addBlankToQueue = useCallback(() => {
    setQueue((prev) => [
      ...prev,
      {
        id: `blank-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        type: 'empty',
        code: '',
        barcodeValue: '',
        description: 'Etiqueta em branco',
        fullName: '',
        price: 0,
        quantity: 1,
      },
    ])
  }, [])

  const removeFromQueue = useCallback((id: string) => {
    setQueue((prev) => prev.filter((i) => i.id !== id))
    // Rascunho: itens de produto com id de registro no PocketBase são apagados
    // do servidor na hora (itens locais/etiquetas em branco não têm registro).
    // Item de OUTRO usuário (403) continua lá — não é dele para apagar.
    if (!id.startsWith('blank-') && !id.startsWith('local-')) {
      labelDraftService.removeDraftItem(id).catch((err) => {
        console.error('Erro ao remover item do rascunho de etiquetas:', err)
      })
    }
  }, [])

  // Edição de quantidade: aceita campo vazio/não numérico DURANTE a digitação
  // (sem forçar mínimo a cada tecla — digitar 3 sobre 1 não vira mais 13).
  const updateQueueQty = useCallback((id: string, raw: string) => {
    setQueue((prev) =>
      prev.map((i) => {
        if (i.id !== id) return i
        if (raw.trim() === '') return { ...i, quantity: '' as unknown as number }
        const n = parseInt(raw, 10)
        return Number.isNaN(n) ? { ...i, quantity: '' as unknown as number } : { ...i, quantity: n }
      }),
    )
  }, [])

  // Ao sair do campo (ou Enter): aplica o mínimo 1 e grava no rascunho.
  // Item de OUTRO usuário (403) vira CÓPIA com owner do usuário atual — o novo
  // id volta para a fila (updateDraftQuantity devolve o id efetivo).
  const commitQueueQty = useCallback((id: string) => {
    let finalQty = 1
    setQueue((prev) =>
      prev.map((i) => {
        if (i.id !== id) return i
        const n = Math.max(1, Math.floor(Number(i.quantity) || 1))
        finalQty = n
        return { ...i, quantity: n }
      }),
    )
    if (!id.startsWith('blank-') && !id.startsWith('local-')) {
      labelDraftService
        .updateDraftQuantity(id, finalQty)
        .then((effectiveId) => {
          if (effectiveId && effectiveId !== id) {
            setQueue((prev) =>
              prev.map((i) => (i.id === id ? { ...i, id: effectiveId, ownedByOther: false } : i)),
            )
          }
        })
        .catch((err) => {
          console.error('Erro ao atualizar quantidade no rascunho de etiquetas:', err)
        })
    }
  }, [])

  // Limpa a fila inteira (botão 'Limpar fila') e apaga o rascunho no servidor.
  const clearQueue = useCallback(() => {
    setQueue([])
    labelDraftService.clearDraft().catch((err) => {
      console.error('Erro ao limpar o rascunho de etiquetas:', err)
      toast({ title: 'Fila limpa na tela, mas falhou ao limpar o rascunho salvo.' })
    })
  }, [])

  // ---------- Histórico: modal de detalhe e 'Recarregar' ----------
  const [historyDetail, setHistoryDetail] = useState<LabelHistoryPayload | null>(null)
  const [reloadingHistory, setReloadingHistory] = useState<string | null>(null)

  /** Fotos de um item do histórico — resolvem o produto só quando existem. */
  const historyItemPhotoUrls = useCallback(
    async (hItem: LabelHistoryPayload['items'][number]): Promise<string[]> => {
      try {
        const product = await labelDraftService.resolveHistoryProduct(hItem)
        return product ? productPhotoUrls(product) : []
      } catch {
        return []
      }
    },
    [productPhotoUrls],
  )

  /**
   * 'Recarregar' uma impressão do histórico: devolve os produtos à fila atual
   * FUNDINDO pelo produto (sem duplicar linha — mesmo comportamento de
   * adicionar pela busca) e persistindo cada novo item no rascunho.
   */
  const handleReloadHistory = useCallback(
    async (entryId: string, payload: LabelHistoryPayload) => {
      setReloadingHistory(entryId)
      try {
        const fresh: Product[] = []
        for (const hItem of payload.items) {
          // Já na fila → pula (fusão pelo produto, sem duplicar linha).
          const product = await labelDraftService.resolveHistoryProduct(hItem)
          if (product && !queuedProductIds.has(product.id)) fresh.push(product)
        }
        if (fresh.length === 0) {
          toast({
            title:
              payload.items.length > 0
                ? 'Nada a recarregar: todos os produtos já estão na fila ou não foram encontrados.'
                : 'Esta impressão não tem produtos recarregáveis.',
          })
          return
        }
        // Mesmo fluxo do lote: local no topo, grava no rascunho e troca o id.
        const localItems = fresh.map((p) => toQueueItem(p))
        setQueue((prev) => [...localItems, ...prev])
        for (let idx = 0; idx < fresh.length; idx++) {
          const p = fresh[idx]
          const localItem = localItems[idx]
          labelDraftService
            .addDraftItem(p.id, p, localItem.quantity, nextSeq())
            .then((draftId) => {
              setQueue((cur) => cur.map((i) => (i.id === localItem.id ? { ...i, id: draftId } : i)))
            })
            .catch((err) => {
              console.error('Erro ao salvar item recarregado no rascunho:', err)
            })
        }
        toast({
          title: `${fresh.length} produto(s) devolvido(s) à fila de impressão (de ${payload.items.length} da impressão).`,
        })
      } catch (err) {
        console.error('Erro ao recarregar impressão do histórico:', err)
        toast({ title: 'Não foi possível recarregar os produtos desta impressão.' })
      } finally {
        setReloadingHistory(null)
      }
    },
    [queuedProductIds, toQueueItem],
  )

  // Histórico de impressões: chamado pelo LabelPrintModal no clique de
  // 'Imprimir Agora' (a folha de calibração não registra). Recarrega a lista.
  const handlePrinted = useCallback(() => {
    labelDraftService
      .recordPrint(
        queue.map((i) => ({
          code: i.type === 'empty' ? '(em branco)' : i.code || '(sem código)',
          quantity: Math.max(1, Math.floor(Number(i.quantity) || 1)),
          description: i.description,
          fullName: i.fullName,
        })),
        {
          showCode: contentOptions.showCode,
          showFullName: contentOptions.showFullName,
          showSellingPrice: contentOptions.showSellingPrice,
        },
        templateId,
      )
      .then(() => labelDraftService.listHistory())
      .then((hist) => setHistoryEntries(hist))
      .catch((err) => console.error('Erro ao atualizar histórico de impressões:', err))
  }, [queue, contentOptions, templateId])

  // ---------- Leitor de código (mesmo comportamento do PDV/Estoque) ----------
  const handleScan = useCallback(async (barcode: string): Promise<boolean> => {
    const code = barcode.trim()
    if (!code) return true
    // APAGA o que estava e preenche o novo valor capturado (nunca acumular).
    setSearch(code)
    try {
      const res = await productService.resolveBarcode(code)
      if (res?.matched && res.product) {
        const resolved = res.product
        setScannedVariation(null)
        setHighlightedProductId(resolved.id)
        setTimeout(() => {
          document
            .getElementById(`label-row-${resolved.id}`)
            ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }, 150)
        if (res.resolution === 'variation' && res.variations?.length) {
          const v = res.variations[0]
          setScannedVariation({
            code: v.code || '',
            variacao: v.variacao || '',
            quantity: v.quantity ?? 0,
          })
          toast({ title: `Variação localizada: ${resolved.code} — ${v.variacao || ''}` })
        } else {
          toast({ title: `Produto localizado: ${resolved.code}` })
        }
        return true
      }
      if (res?.matched && res.ambiguous) {
        toast({ title: 'Código ambíguo: refine a busca (leia a etiqueta completa do produto).' })
        return true
      }
      toast({ title: 'Código não encontrado.' })
      return false
    } catch (err) {
      console.error('Erro ao resolver código de barras:', err)
      toast({ title: 'Código não encontrado.' })
      return false
    }
  }, [])

  // Leitor físico: lê INDEPENDENTE de o campo estar selecionado.
  // Buffer global de teclas rápidas; Enter finaliza a leitura e resolve.
  useEffect(() => {
    let buffer = ''
    let lastTime = 0
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const isTypingField =
        !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
      // Digitando num campo (busca/quantidade): o Enter do campo resolve; não intercepta.
      if (isTypingField) return
      if (e.key === 'Enter') {
        const code = buffer.trim()
        buffer = ''
        if (code) {
          e.preventDefault()
          void handleScan(code)
        }
        return
      }
      if (e.key.length === 1) {
        const now = Date.now()
        // Nova leitura (pausa longa): descarta o buffer anterior — nunca acumular.
        if (now - lastTime > 100) buffer = ''
        buffer += e.key
        lastTime = now
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [handleScan])

  // Enter no campo de busca também resolve (digitação manual no formato do PDV).
  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (search.trim()) void handleScan(search.trim())
  }

  // ---------- Upload em lote ----------
  const openBatchModal = useCallback(async () => {
    setBatchOpen(true)
    setBatchLoading(true)
    try {
      const records = await productService.getProducts({ perPage: 500, sort: '-created' })
      setBatchProducts(records.items)
    } catch (err) {
      console.error('Erro ao carregar produtos para o lote:', err)
      toast({ title: 'Não foi possível carregar os produtos para conferência do lote.' })
    } finally {
      setBatchLoading(false)
    }
  }, [])

  const handleApplyBatch = useCallback(
    (matchedIds: string[], result: MatchResult) => {
      const seen = new Set<string>()
      const matched = matchedIds
        .map((id) => batchProducts.find((p) => p.id === id))
        .filter((p): p is Product => {
          if (!p) return false
          if (seen.has(p.id)) return false
          seen.add(p.id)
          return true
        })
      // Produtos do lote entram no TOPO da fila (mais recentes primeiro),
      // SEM repetir os que já estão na fila; etiquetas em branco que já
      // estavam no final permanecem no final.
      setQueue((prev) => {
        const already = new Set(
          prev.filter((i) => i.type === 'product' && i.productId).map((i) => i.productId as string),
        )
        const fresh = matched.filter((p) => !already.has(p.id))
        // Persiste cada novo item do lote no rascunho (sem botão).
        const localItems = fresh.map((p) => toQueueItem(p))
        for (let idx = 0; idx < fresh.length; idx++) {
          const p = fresh[idx]
          const localItem = localItems[idx]
          localIdByProductIdRef.current.set(p.id, localItem.id)
          labelDraftService
            .addDraftItem(p.id, p, localItem.quantity, nextSeq())
            .then((draftId) => {
              setQueue((cur) => cur.map((i) => (i.id === localItem.id ? { ...i, id: draftId } : i)))
            })
            .catch((err) => {
              console.error('Erro ao salvar item do lote no rascunho:', err)
            })
        }
        return [...localItems, ...prev]
      })
      toast({
        title: `${result.matchedCount} produto(s) adicionado(s) de ${result.totalInputCodes} códigos da lista; ${result.unmatchedCount} sem correspondência.`,
      })
    },
    [batchProducts, toQueueItem],
  )
  // (dependência productPhotoUrls já inclusa via toQueueItem)

  const contentToggle = (key: keyof LabelContentOptions, labelText: string) => (
    <div key={key} className="flex items-center gap-2">
      <Checkbox
        id={`label-opt-${key}`}
        checked={contentOptions[key]}
        onCheckedChange={(v) => setContentOptions((prev) => ({ ...prev, [key]: !!v }))}
      />
      <Label htmlFor={`label-opt-${key}`} className="text-xs text-[#6B655E] cursor-pointer">
        {labelText}
      </Label>
    </div>
  )

  return (
    <div className="space-y-6">
      {/* Cabeçalho */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#E5DFD5] pb-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="p-2 rounded-lg bg-[#C6A664]/20 text-[#7A5C2E]">
              <Tags className="h-5 w-5" />
            </span>
            <h1 className="font-serif text-2xl md:text-3xl font-bold text-[#2D2A26]">
              Geração de Etiquetas
            </h1>
          </div>
          <p className="text-sm text-[#6B655E] mt-1">
            Monte a fila de etiquetas, adicione em branco para reaproveitar folhas e imprima no
            gabarito Pimaco.
          </p>
        </div>

        <div className="flex flex-col items-start md:items-end gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {/* v0.0.310: rascunho NÃO carrega sozinho — o botão abre a seleção
                com UM RASCUNHO POR OPERADOR (nome, data/hora do último
                salvamento e nº de itens). Clicar num deles carrega a fila
                daquele rascunho; assumir o de outro não apaga o original. */}
            <Button
              type="button"
              variant="outline"
              onClick={openDraftOwners}
              disabled={draftLoading}
              className="border-[#7A5C2E] text-[#7A5C2E] bg-[#FDFBF7] hover:bg-[#F3EAD8] font-semibold"
              aria-label="Carregar um rascunho salvo da fila de etiquetas"
            >
              <FolderOpen className="h-4 w-4 mr-1.5" />
              {draftLoading ? 'Carregando…' : 'Carregar rascunho'}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={openBatchModal}
              className="border-[#7A5C2E] text-[#7A5C2E] bg-[#FDFBF7] hover:bg-[#F3EAD8] font-semibold"
            >
              <Upload className="h-4 w-4 mr-1.5" />
              Upload em lote
            </Button>
          </div>
        </div>
      </div>

      {/* Busca com leitor de código de barras */}
      <Card className="border-[#E5DFD5] bg-white shadow-xs">
        <CardContent className="p-4">
          <form onSubmit={handleSearchSubmit} className="flex flex-col md:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-[#6B655E]" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por código, SKU, nome ou descrição (Enter resolve leitura de variação, ex.: 1106 V1)"
                className="pl-9 pr-24 border-[#E5DFD5] focus-visible:ring-[#C6A664]"
                aria-label="Buscar produtos"
              />
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="absolute right-2 top-1.5 inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-[#7A5C2E] hover:bg-[#F3EAD8]"
                aria-label="Abrir leitor de código de barras"
              >
                <ScanLine className="h-4 w-4" />
                Ler código
              </button>
            </div>
            <Button
              type="submit"
              variant="outline"
              className="border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8]"
            >
              Resolver código
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Tabela de produtos buscados (servidor) */}
      <Card className="border-[#E5DFD5] bg-white shadow-xs">
        <CardContent className="p-0">
          <div className="px-4 py-3 border-b border-[#E5DFD5] flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#2D2A26]">
              Produtos encontrados{' '}
              <span className="text-[#6B655E] font-normal">
                ({loading ? 'buscando…' : `${results.length} de ${totalFound} no servidor`})
              </span>
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#E5DFD5] bg-[#FDFBF7] text-left text-xs uppercase tracking-wide text-[#6B655E]">
                  <th className="py-2.5 px-4 font-semibold">Foto</th>
                  <th className="py-2.5 px-4 font-semibold">Código</th>
                  <th className="py-2.5 px-4 font-semibold">Nome do produto</th>
                  <th className="py-2.5 px-4 font-semibold">Categoria</th>
                  <th className="py-2.5 px-4 font-semibold">Variação</th>
                  <th className="py-2.5 px-4 font-semibold text-center">Estoque atual</th>
                  <th className="py-2.5 px-4 font-semibold">Valor unitário</th>
                  <th className="py-2.5 px-4 font-semibold">Data de cadastro</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Ação</th>
                </tr>
              </thead>
              <tbody>
                {results.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-[#6B655E]">
                      {loading ? 'Buscando produtos…' : 'Nenhum produto encontrado.'}
                    </td>
                  </tr>
                ) : (
                  pagedResults.map((p) => {
                    const isHighlighted = highlightedProductId === p.id
                    const isAdded = queuedProductIds.has(p.id)
                    const varBadge = isHighlighted
                      ? scannedVariation?.variacao || scannedVariation?.code || ''
                      : ''
                    return (
                      <tr
                        key={p.id}
                        id={`label-row-${p.id}`}
                        className={`border-b border-[#F3EAD8] transition-colors hover:bg-[#FDFBF7] ${
                          isHighlighted ? 'bg-[#C6A664]/25 ring-1 ring-inset ring-[#7A5C2E]' : ''
                        }`}
                      >
                        <td className="py-2.5 px-4">
                          {(() => {
                            const urls = productPhotoUrls(p)
                            const displayPhoto = getProductDisplayPhoto(p)
                            if (urls.length === 0) {
                              return displayPhoto ? (
                                <img
                                  src={displayPhoto}
                                  alt={`Foto do produto ${p.code || p.description}`}
                                  width={48}
                                  height={48}
                                  loading="lazy"
                                  className="h-12 w-12 rounded object-cover border border-[#E5DFD5]"
                                />
                              ) : (
                                <div
                                  className="h-12 w-12 rounded bg-[#F3EAD8] border border-[#E5DFD5] flex items-center justify-center text-[#B8A88A]"
                                  aria-hidden="true"
                                >
                                  <ImageIcon className="h-4 w-4" />
                                </div>
                              )
                            }
                            return (
                              <button
                                type="button"
                                onClick={() => openPhotoLightbox(urls, 0, p.code || p.description)}
                                className="relative group rounded overflow-hidden border border-[#E5DFD5] focus-visible:outline-2 focus-visible:outline-[#7A5C2E]"
                                aria-label={`Ampliar foto do produto ${p.code || p.description}`}
                              >
                                <img
                                  src={displayPhoto || urls[0]}
                                  alt=""
                                  width={48}
                                  height={48}
                                  loading="lazy"
                                  className="h-12 w-12 object-cover"
                                />
                                <span className="absolute inset-0 bg-black/0 group-hover:bg-black/25 group-focus-visible:bg-black/25 transition-colors flex items-center justify-center">
                                  <ZoomIn className="h-4 w-4 text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity" />
                                </span>
                              </button>
                            )
                          })()}
                        </td>
                        <td className="py-2.5 px-4">
                          <span className="font-mono text-xs font-bold text-[#7A5C2E]">
                            {p.codigo_barras ||
                              p.codigo_barras_tecson ||
                              p.sku_novo ||
                              p.sku_scaglioni ||
                              p.code}
                          </span>
                          {varBadge && (
                            <Badge
                              variant="outline"
                              className="ml-2 border-[#7A5C2E] text-[#7A5C2E] bg-white text-[9px] px-1.5 py-0 h-4 font-semibold"
                            >
                              {varBadge}
                              {typeof scannedVariation?.quantity === 'number' &&
                                ` · ${scannedVariation.quantity} un.`}
                            </Badge>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-[#2D2A26]">
                          {p.nome_produto?.trim() || p.description}
                        </td>
                        <td className="py-2.5 px-4 text-xs text-[#6B655E]">
                          {productCategoryName(p)}
                        </td>
                        <td className="py-2.5 px-4 text-xs text-[#6B655E]">
                          {getProductVariationBadge(p) || '—'}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs font-semibold text-[#2E7D4F] text-center">
                          {p.quantity ?? 0}
                        </td>
                        <td className="py-2.5 px-4 font-semibold text-[#2D2A26]">
                          {(p.selling_price ?? 0).toLocaleString('pt-BR', {
                            style: 'currency',
                            currency: 'BRL',
                          })}
                        </td>
                        <td className="py-2.5 px-4 text-xs whitespace-nowrap text-[#2D2A26]">
                          {formatDate(p.created)}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          {isAdded ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled
                              className="h-8 bg-[#2E7D4F] hover:bg-[#2E7D4F] text-white opacity-90 cursor-not-allowed"
                              aria-label={`Produto ${p.code || p.description} já está na fila de impressão`}
                            >
                              <Check className="h-4 w-4 mr-1" />
                              Adicionado
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => addProductToQueue(p)}
                              className="h-8 bg-[#7A5C2E] hover:bg-[#634924] text-white"
                              aria-label={`Adicionar etiqueta do produto ${p.code || p.description}`}
                            >
                              <Plus className="h-4 w-4 mr-1" />
                              Adicionar
                            </Button>
                          )}
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
          {results.length > RESULTS_PER_PAGE && (
            <div className="px-4 py-3 border-t border-[#E5DFD5] flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-[#6B655E]">
                Página <span className="font-semibold text-[#2D2A26]">{safePage}</span> de{' '}
                {pageCount} — exibindo {(safePage - 1) * RESULTS_PER_PAGE + 1}–
                {Math.min(safePage * RESULTS_PER_PAGE, results.length)} de {results.length} produtos
                {totalFound > results.length ? ` (${totalFound} no servidor — refine a busca)` : ''}
              </p>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((pg) => Math.max(1, pg - 1))}
                  disabled={safePage <= 1}
                  className="h-8 border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] disabled:opacity-40"
                  aria-label="Página anterior de produtos encontrados"
                >
                  <ChevronLeft className="h-4 w-4" />
                  Anterior
                </Button>
                {pageNumbersToShow.map((n) => (
                  <Button
                    key={n}
                    type="button"
                    variant={n === safePage ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => setPage(n)}
                    className={
                      n === safePage
                        ? 'h-8 w-8 p-0 bg-[#7A5C2E] hover:bg-[#634924] text-white'
                        : 'h-8 w-8 p-0 border-[#E5DFD5] text-[#7A5C2E] hover:bg-[#F3EAD8]'
                    }
                    aria-label={`Ir para a página ${n} de produtos encontrados`}
                    aria-current={n === safePage ? 'page' : undefined}
                  >
                    {n}
                  </Button>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((pg) => Math.min(pageCount, pg + 1))}
                  disabled={safePage >= pageCount}
                  className="h-8 border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] disabled:opacity-40"
                  aria-label="Próxima página de produtos encontrados"
                >
                  Próxima
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Quadro de dados e configuração de impressão (entre a tabela e a fila) */}
      <Card className="border-[#C6A664]/60 bg-[#FDFBF7] shadow-xs">
        <CardContent className="p-4">
          <h2 className="text-sm font-bold text-[#2D2A26] mb-3">
            Dados e configuração de impressão
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-3">
              {/* Contagem de etiquetas (soma as quantidades da fila) */}
              <Badge
                variant="outline"
                className="border-[#C6A664] bg-white text-[#7A5C2E] text-xs px-3 py-1.5 h-auto"
              >
                {counts.total} etiquetas · {counts.filled} preenchidas · {counts.empty} vazias
              </Badge>

              {/* Gabarito de impressão */}
              <div className="flex items-center gap-2">
                <Label htmlFor="label-template-select" className="text-xs text-[#6B655E] shrink-0">
                  Gabarito:
                </Label>
                <select
                  id="label-template-select"
                  value={templateId}
                  onChange={(e) => setTemplateId(e.target.value)}
                  className="h-8 rounded-md border border-[#E5DFD5] bg-white px-2 text-xs text-[#2D2A26]"
                >
                  {Object.values(LABEL_TEMPLATES).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Botões de ação da impressão */}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={addBlankToQueue}
                  className="border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8]"
                >
                  <PackageOpen className="h-4 w-4 mr-1.5" />
                  Etiqueta em branco
                </Button>

                <Button
                  type="button"
                  onClick={() => setPrintOpen(true)}
                  disabled={counts.total === 0}
                  className="bg-[#7A5C2E] hover:bg-[#634924] text-white font-bold"
                >
                  <Printer className="h-4 w-4 mr-1.5" />
                  Imprimir fila ({counts.total})
                </Button>
              </div>
            </div>

            {/* Opções de impressão — uma por linha */}
            <div className="flex flex-col gap-2 md:border-l md:border-[#E5DFD5] md:pl-4 justify-center">
              {contentToggle('showCode', 'Imprimir código abaixo do código de barras')}
              {contentToggle('showFullName', 'Imprimir nome/categoria')}
              {contentToggle('showSellingPrice', 'Imprimir preço de venda')}
            </div>
          </div>

          {/* Ajustes avançados de impressão (calibração) — só para a EBF23 */}
          {isEBF23 && (
            <div className="mt-4 pt-4 border-t border-[#E5DFD5]">
              <LabelCalibrationSettings
                templateId={templateId}
                offsets={manualOffsets}
                onChange={setManualOffsets}
                onSave={handleSaveCalibration}
                onReset={handleResetCalibration}
                onPrintCalibration={() => setCalibrationOpen(true)}
                base={{
                  marginTop: template.marginTopMm,
                  marginLeft: template.marginLeftMm,
                  gapVertical: template.gapVerticalMm,
                  gapHorizontal: template.gapHorizontalMm,
                }}
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Fila de impressão */}
      <Card className="border-[#E5DFD5] bg-white shadow-xs">
        <CardContent className="p-0">
          <div className="px-4 py-3 border-b border-[#E5DFD5] flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-[#2D2A26]">
              Fila de impressão{' '}
              <span className="text-[#6B655E] font-normal">
                (produtos no topo · brancas no final · salva automaticamente)
              </span>
            </h2>
            {queue.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={clearQueue}
                className="h-8 text-[#B3261E] hover:bg-[#B3261E]/10"
              >
                Limpar fila
              </Button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#E5DFD5] bg-[#FDFBF7] text-left text-xs uppercase tracking-wide text-[#6B655E]">
                  <th className="py-2.5 px-4 font-semibold w-16">#</th>
                  <th className="py-2.5 px-4 font-semibold">Foto</th>
                  <th className="py-2.5 px-4 font-semibold">Conteúdo</th>
                  <th className="py-2.5 px-4 font-semibold w-24 text-center">Qtd</th>
                  <th className="py-2.5 px-4 font-semibold text-right w-20">Ação</th>
                </tr>
              </thead>
              <tbody>
                {queue.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-[#6B655E]">
                      {draftLoading
                        ? 'Carregando rascunho…'
                        : draftChecking
                          ? 'Verificando rascunho salvo…'
                          : 'Fila vazia. Adicione produtos pela busca, etiquetas em branco ou use o botão Carregar rascunho.'}
                    </td>
                  </tr>
                ) : (
                  queue.map((item, idx) => (
                    <tr
                      key={item.id}
                      className={`border-b border-[#F3EAD8] ${
                        item.type === 'empty' ? 'bg-[#FDFBF7]/60' : ''
                      }`}
                    >
                      <td className="py-2 px-4 font-mono text-xs text-[#6B655E]">{idx + 1}</td>
                      <td className="py-2 px-4">
                        {item.type === 'empty' ? (
                          <div
                            className="h-12 w-12 rounded bg-[#F3EAD8] border border-[#E5DFD5]"
                            aria-hidden="true"
                          />
                        ) : item.photo?.url ? (
                          <button
                            type="button"
                            onClick={() =>
                              openPhotoLightbox(
                                [item.photo!.url],
                                0,
                                item.code || item.fullName || item.description,
                              )
                            }
                            className="relative group rounded overflow-hidden border border-[#E5DFD5] focus-visible:outline-2 focus-visible:outline-[#7A5C2E]"
                            aria-label={`Ampliar foto do produto ${item.code || item.description}`}
                          >
                            <img
                              src={item.photo.url}
                              alt=""
                              width={48}
                              height={48}
                              loading="lazy"
                              className="h-12 w-12 object-cover"
                            />
                            <span className="absolute inset-0 bg-black/0 group-hover:bg-black/25 group-focus-visible:bg-black/25 transition-colors flex items-center justify-center">
                              <ZoomIn className="h-4 w-4 text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity" />
                            </span>
                          </button>
                        ) : (
                          <div
                            className="h-12 w-12 rounded bg-[#F3EAD8] border border-[#E5DFD5] flex items-center justify-center text-[#B8A88A]"
                            aria-hidden="true"
                          >
                            <ImageIcon className="h-4 w-4" />
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-4">
                        {item.type === 'empty' ? (
                          <span className="text-[#6B655E] italic">Etiqueta em branco</span>
                        ) : (
                          <div className="min-w-0">
                            <span className="font-mono text-xs font-bold text-[#7A5C2E] mr-2">
                              {item.code}
                            </span>
                            <span className="text-[#2D2A26]">
                              {item.fullName || item.description}
                            </span>
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-4 text-center">
                        <Input
                          type="number"
                          min={1}
                          inputMode="numeric"
                          value={item.quantity}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => updateQueueQty(item.id, e.target.value)}
                          onBlur={() => commitQueueQty(item.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              commitQueueQty(item.id)
                              ;(e.currentTarget as HTMLInputElement).blur()
                            }
                          }}
                          className="h-8 w-16 mx-auto text-center"
                          aria-label={`Quantidade de etiquetas — ${item.type === 'empty' ? 'em branco' : item.code}`}
                        />
                      </td>
                      <td className="py-2 px-4 text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => removeFromQueue(item.id)}
                          className="h-8 w-8 text-[#B3261E] hover:bg-[#B3261E]/10"
                          aria-label={`Remover item ${item.type === 'empty' ? 'etiqueta em branco' : item.code}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Histórico das últimas 10 impressões (kind='history') */}
      <Card className="border-[#E5DFD5] bg-white shadow-xs">
        <CardContent className="p-0">
          <div className="px-4 py-3 border-b border-[#E5DFD5] flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-[#2D2A26] flex items-center gap-2">
              <History className="h-4 w-4 text-[#7A5C2E]" />
              Histórico de impressões
              <span className="text-[#6B655E] font-normal">(últimas 10)</span>
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#E5DFD5] bg-[#FDFBF7] text-left text-xs uppercase tracking-wide text-[#6B655E]">
                  <th className="py-2.5 px-4 font-semibold">Data/hora</th>
                  <th className="py-2.5 px-4 font-semibold">Itens impressos</th>
                  <th className="py-2.5 px-4 font-semibold text-center">Etiquetas</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Ações</th>
                </tr>
              </thead>
              <tbody>
                {historyEntries.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-[#6B655E]">
                      {historyLoading
                        ? 'Carregando histórico…'
                        : 'Nenhuma impressão registrada ainda.'}
                    </td>
                  </tr>
                ) : (
                  historyEntries.map(({ id, payload }) => {
                    const totalQty = payload.items.reduce(
                      (acc, it) => acc + Math.max(1, Math.floor(Number(it.quantity) || 1)),
                      0,
                    )
                    return (
                      <tr key={id} className="border-b border-[#F3EAD8]">
                        <td className="py-2 px-4 text-xs whitespace-nowrap text-[#6B655E]">
                          {formatDateTime(payload.printedAt)}
                        </td>
                        <td className="py-2 px-4 text-[#2D2A26]">
                          {/* Clique na impressão abre o modal com os produtos */}
                          <button
                            type="button"
                            onClick={() => setHistoryDetail(payload)}
                            className="text-left underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[#7A5C2E]"
                            aria-label={`Ver produtos da impressão de ${formatDateTime(payload.printedAt)}`}
                          >
                            {payload.items
                              .map((it) => `${it.code}${it.quantity > 1 ? ` ×${it.quantity}` : ''}`)
                              .join(', ')}
                          </button>
                        </td>
                        <td className="py-2 px-4 text-center font-mono text-xs font-semibold text-[#2D2A26]">
                          {totalQty}
                        </td>
                        <td className="py-2 px-4 text-right">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handleReloadHistory(id, payload)}
                            disabled={reloadingHistory !== null}
                            className="h-8 border-[#7A5C2E] text-[#7A5C2E] hover:bg-[#F3EAD8]"
                            aria-label={`Recarregar os produtos da impressão de ${formatDateTime(payload.printedAt)} na fila`}
                          >
                            <RefreshCw
                              className={`h-3.5 w-3.5 mr-1 ${reloadingHistory === id ? 'animate-spin' : ''}`}
                            />
                            Recarregar
                          </Button>
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Leitor de código de barras (câmera) — mesmo componente do PDV */}
      <BarcodeScannerModal
        isOpen={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScan={(code) => handleScan(code)}
        originTitle="Geração de Etiquetas"
      />

      {/* Upload em lote (planilha/lista de códigos) */}
      <BarcodeBatchUploadModal
        open={batchOpen}
        onOpenChange={setBatchOpen}
        products={batchProducts}
        onApplySelection={handleApplyBatch}
      />

      {/* Prévia de impressão — os offsets da calibração chegam ao modal e
          valem para a PRÉVIA e para o CSS de impressão (@page + gaps) */}
      <LabelPrintModal
        isOpen={printOpen}
        onClose={() => setPrintOpen(false)}
        template={template}
        items={queue}
        contentOptions={contentOptions}
        manualOffsets={manualOffsets}
        onPrinted={handlePrinted}
      />

      {/* Folha de calibração EBF23 — 40 posições numeradas, sem dados reais */}
      <LabelPrintModal
        isOpen={calibrationOpen}
        onClose={() => setCalibrationOpen(false)}
        template={template}
        items={[]}
        contentOptions={contentOptions}
        manualOffsets={manualOffsets}
        calibrationSheet
      />

      {/* v0.0.310: seleção de rascunho — UM POR OPERADOR (dono, data/hora e nº de itens) */}
      <Dialog open={draftOwnersOpen} onOpenChange={setDraftOwnersOpen}>
        <DialogContent className="sm:max-w-lg bg-white">
          <DialogHeader>
            <DialogTitle>Carregar rascunho</DialogTitle>
            <DialogDescription>
              Rascunhos salvos por operador. Assumir o de outro NÃO apaga o dele — as suas
              alterações passam a ficar salvas no SEU rascunho.
            </DialogDescription>
          </DialogHeader>
          {draftOwnersLoading ? (
            <p className="py-6 text-center text-sm text-[#6B655E]">Buscando rascunhos…</p>
          ) : draftOwners.length === 0 ? (
            <p className="py-6 text-center text-sm text-[#6B655E]">
              Nenhum rascunho salvo no momento.
            </p>
          ) : (
            <ul className="max-h-80 overflow-y-auto divide-y divide-[#F3EAD8]">
              {draftOwners.map((o) => (
                <li key={o.ownerId}>
                  <button
                    type="button"
                    onClick={() => handleLoadDraft(o)}
                    disabled={draftLoading}
                    className="w-full text-left px-3 py-2.5 hover:bg-[#F3EAD8] focus-visible:outline-2 focus-visible:outline-[#7A5C2E] transition-colors disabled:opacity-50"
                  >
                    <span className="font-semibold text-sm text-[#2D2A26]">{o.ownerName}</span>
                    <span className="block text-xs text-[#6B655E] mt-0.5">
                      {o.updatedAt ? formatDateTime(o.updatedAt) : 'sem data'} — {o.itemCount}{' '}
                      {o.itemCount === 1 ? 'item' : 'itens'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>

      {/* v0.0.310: modal de detalhe da impressão do histórico (fecha com X ou clique fora) */}
      <Dialog open={!!historyDetail} onOpenChange={(open) => !open && setHistoryDetail(null)}>
        <DialogContent className="sm:max-w-2xl bg-white">
          <DialogHeader>
            <DialogTitle>
              Impressão de {historyDetail ? formatDateTime(historyDetail.printedAt) : ''}
            </DialogTitle>
            <DialogDescription>
              Produtos desta impressão. Clique na foto para ampliar; 'Recarregar' devolve os
              produtos à fila atual.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[60dvh] overflow-y-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#E5DFD5] text-left text-xs uppercase tracking-wide text-[#6B655E]">
                  <th className="py-2 px-3 font-semibold w-16">Foto</th>
                  <th className="py-2 px-3 font-semibold">Código</th>
                  <th className="py-2 px-3 font-semibold">Nome</th>
                  <th className="py-2 px-3 font-semibold text-center">Qtd</th>
                  <th className="py-2 px-3 font-semibold text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {(() => {
                  const totalQty = historyDetail
                    ? historyDetail.items.reduce(
                        (acc, it) => acc + Math.max(1, Math.floor(Number(it.quantity) || 1)),
                        0,
                      )
                    : 0
                  return historyDetail?.items.map((it, idx) => (
                    <tr key={`${it.code}-${idx}`} className="border-b border-[#F3EAD8]">
                      <td className="py-2 px-3">
                        <HistoryItemPhoto
                          item={it}
                          onPhotos={historyItemPhotoUrls}
                          onZoom={openPhotoLightbox}
                        />
                      </td>
                      <td className="py-2 px-3 font-mono text-xs text-[#7A5C2E]">{it.code}</td>
                      <td className="py-2 px-3 text-[#2D2A26]">
                        {it.fullName || it.description || '—'}
                      </td>
                      <td className="py-2 px-3 text-center font-mono text-xs">{it.quantity}</td>
                      <td className="py-2 px-3 text-right font-mono text-xs font-semibold text-[#2D2A26]">
                        {idx === 0 ? totalQty : ''}
                      </td>
                    </tr>
                  ))
                })()}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-[#6B655E]">
            Total de etiquetas desta impressão:{' '}
            <span className="font-semibold">
              {historyDetail
                ? historyDetail.items.reduce(
                    (acc, it) => acc + Math.max(1, Math.floor(Number(it.quantity) || 1)),
                    0,
                  )
                : 0}
            </span>
          </p>
        </DialogContent>
      </Dialog>

      {/* v0.0.308: ampliação das fotos (busca e fila) */}
      {lightbox && (
        <ImageLightbox
          open
          photos={lightbox.photos}
          initialIndex={lightbox.index}
          title={lightbox.title}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  )
}

/**
 * Foto de um item do modal de detalhe da impressão: resolve as URLs do produto
 * do histórico (só quando o produto ainda existe) e amplia no mesmo lightbox
 * da página. Sem foto: placeholder mudo.
 */
function HistoryItemPhoto({
  item,
  onPhotos,
  onZoom,
}: {
  item: LabelHistoryPayload['items'][number]
  onPhotos: (item: LabelHistoryPayload['items'][number]) => Promise<string[]>
  onZoom: (photos: string[], index: number, title?: string) => void
}) {
  const [urls, setUrls] = useState<string[] | null>(null)

  useEffect(() => {
    let cancelled = false
    onPhotos(item).then((u) => {
      if (!cancelled) setUrls(u)
    })
    return () => {
      cancelled = true
    }
  }, [item, onPhotos])

  if (!urls || urls.length === 0) {
    return (
      <div
        className="h-10 w-10 rounded bg-[#F3EAD8] border border-[#E5DFD5] flex items-center justify-center text-[#B8A88A]"
        aria-hidden="true"
      >
        <ImageIcon className="h-4 w-4" />
      </div>
    )
  }
  return (
    <button
      type="button"
      onClick={() => onZoom(urls, 0, item.fullName || item.description || item.code)}
      className="relative group rounded overflow-hidden border border-[#E5DFD5] focus-visible:outline-2 focus-visible:outline-[#7A5C2E]"
      aria-label={`Ampliar foto de ${item.fullName || item.description || item.code}`}
    >
      <img
        src={urls[0]}
        alt=""
        width={40}
        height={40}
        loading="lazy"
        className="h-10 w-10 object-cover"
      />
      <span className="absolute inset-0 bg-black/0 group-hover:bg-black/25 transition-colors flex items-center justify-center">
        <ZoomIn className="h-3.5 w-3.5 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
      </span>
    </button>
  )
}
