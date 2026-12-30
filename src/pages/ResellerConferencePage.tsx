import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  RotateCcw,
  Barcode,
  Search,
  AlertTriangle,
  Package,
  ArrowLeft,
  RefreshCw,
  Loader2,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'

import { getBackendErrorMessage } from '@/lib/backendErrors'
import { useAuth } from '@/contexts/AuthContext'
import { resellerService } from '@/services/resellerService'
import { resellerStockService } from '@/services/resellerStockService'
import { productService } from '@/services/productService'
import { Reseller, ResellerSale, ResellerStockItem, ResellerDelivery, Product } from '@/types'
import { formatCurrency } from '@/lib/formatters'
import { getProductFullName } from '@/types/labelContent'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent } from '@/components/ui/card'
import {
  DevolutionRow,
  DevolutionBucket,
  DevolutionTable,
} from '@/components/resellers/DevolucaoTables'
import { ScanAudioSelector } from '@/components/resellers/ScanAudioSelector'
import { useScanAudio } from '@/hooks/useScanAudio'
import { useBarcodeUsbScanner } from '@/hooks/useBarcodeUsbScanner'
import { playScanFeedback } from '@/lib/scanAudioFeedback'
import {
  buildBagOriginMap,
  buildBagPriceMap,
  buildReturnItemsPayload,
  coveredBagsLabel,
  computeIntactSaleIds,
  rowsFromStock,
  rowsFromSales,
  moveDevolutionRows,
  toggleDevolutionCharge,
  computeDevolutionFinance,
  DevolutionRows,
} from '@/lib/resellerDevolution'
import { FinanceiroAcertoCard, PaymentEntry } from '@/components/resellers/FinanceiroAcertoCard'
import { ReturnSessionEventLog } from '@/components/resellers/ReturnSessionEventLog'
import {
  DevolutionPrintModal,
  type DevolutionPrintModel,
} from '@/components/resellers/DevolutionPrintModal'
import { Printer } from 'lucide-react'
import { useReturnSession } from '@/hooks/useReturnSession'
import { applySessionToRows } from '@/services/returnSessionService'
import { ReturnSessionRecord } from '@/services/returnSessionService'

const SCAN_MIN_LENGTH = 3

const digitsOf = (s: string) => String(s || '').replace(/\D/g, '')

const EMPTY_ROWS: DevolutionRows = {
  bag: [],
  devolvidos: [],
  vendidas: [],
  extraviado: [],
}

/** Peça exibida no quadrado grande: dados visuais da última leitura válida. */
interface LastPiece {
  photo: string | null
  nome: string
  codigo: string
  preco: number
}

/** Opção apresentada quando o resolvedor responde que o código é AMBÍGUO. */
interface AmbiguousOption {
  id: string
  /** Variação REAL de product_variations (ausente nas opções de múltiplos produtos). */
  variation_id?: string
  code?: string
  variacao?: string
  variation_sku?: string
  description?: string
  selling_price?: number
  quantity?: number
}

interface AmbiguousChoices {
  code: string
  message: string
  options: AmbiguousOption[]
}

export default function ResellerConferencePage() {
  const [searchParams] = useSearchParams()
  const resellerId = searchParams.get('reseller') || ''

  const [reseller, setReseller] = useState<Reseller | null>(null)
  const [stockItems, setStockItems] = useState<ResellerStockItem[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)

  // As 4 tabelas: bag (posse) nasce do estoque; vendidas das vendas do PDV;
  // devolvidos e extraviado começam vazias e são populadas por leitura/movimento.
  const [rows, setRows] = useState<DevolutionRows>(EMPTY_ROWS)
  // Vendas do PDV e maleta de origem usados só no fechamento (refs, sem re-render).
  const openSalesRef = useRef<ResellerSale[]>([])
  const deliveryRef = useRef<ResellerDelivery | null>(null)
  // v0.0.423: todas as maletas carregadas (peça → maletas de origem na impressão).
  const deliveryListRef = useRef<ResellerDelivery[]>([])
  const [lastPiece, setLastPiece] = useState<LastPiece | null>(null)
  const [scanInput, setScanInput] = useState('')
  const [scanAlert, setScanAlert] = useState<string | null>(null)
  const [isProcessingScan, setIsProcessingScan] = useState(false)
  // v0.0.406: código ambíguo — opções (produto/variação) aguardando escolha.
  const [ambiguousOptions, setAmbiguousOptions] = useState<AmbiguousChoices | null>(null)

  const { user } = useAuth()
  const { audioFlags, audioFlagsRef, changeAudioFlags } = useScanAudio(user?.id)

  // ---------------------------------------------------------------------
  // Sessão de devolução no banco (Bloco B, v0.0.417): load, autosave,
  // eventos, aviso de sessão aberta por outro usuário e import-local.
  // ---------------------------------------------------------------------
  // Maleta de origem em state (o hook de sessão grava no autosave) — espelha
  // o deliveryRef preenchido na carga abaixo.
  const [originDelivery, setOriginDelivery] = useState<ResellerDelivery | null>(null)
  const returnSession = useReturnSession(resellerId, {
    currentUserName: user?.name || '',
    deliveryId: originDelivery?.id,
    deliveryCode: originDelivery?.code,
  })
  const { queueChange, finalizeSession, importLegacyDraftIfEmpty, loadSession } = returnSession

  // v0.0.423: peça → maletas de origem (maletas em posse que entregaram cada
  // peça) — alimenta "Maletas cobertas" no resumo da impressão.
  const originMap = useMemo(
    () => buildBagOriginMap(deliveryListRef.current || [], []),
    // deliveryListRef é preenchido pela carga (sem re-render): recalcula junto.
    [loadAttempt],
  )
  const coveredBags = useMemo(
    () => coveredBagsLabel(originMap, [...rows.devolvidos, ...rows.vendidas, ...rows.extraviado]),
    [originMap, rows],
  )

  // ---------------------------------------------------------------------
  // Carga: revendedora, posse, maletas (preço de origem), vendas do PDV
  // ---------------------------------------------------------------------
  useEffect(() => {
    if (!resellerId) {
      setIsLoading(false)
      return
    }
    let cancelled = false
    setIsLoading(true)
    setLoadError(null)
    Promise.all([
      resellerService.getResellerById(resellerId),
      resellerStockService.getAllResellerStockItems(resellerId),
      resellerStockService.getResellerSales({ resellerId }),
      resellerStockService.getReturns({ resellerId }),
      // Maletas para o preço de origem; falha aqui não derruba a página.
      resellerStockService.getDeliveries({ resellerId }).catch(() => [] as ResellerDelivery[]),
    ])
      .then(async ([r, stock, salesList, returnsList, deliveryList]) => {
        if (cancelled) return
        setReseller(r)
        setStockItems(stock)

        const priceMap = buildBagPriceMap(deliveryList, returnsList)
        deliveryRef.current = deliveryList[0] || null
        deliveryListRef.current = deliveryList
        setOriginDelivery(deliveryList[0] || null)
        const bag = rowsFromStock(stock, priceMap)

        // Vendidas: só vendas CONCLUÍDAS no PDV que ainda não foram acertadas.
        const openSales = salesList.filter(
          (sale) => sale.status === 'completed' && !sale.settlement_return,
        )
        const productIds = Array.from(
          new Set(
            openSales
              .flatMap((sale) => (sale.items || []).map((item) => item.product_id))
              .filter(Boolean),
          ),
        )
        const products = await Promise.all(
          productIds.map((id) => productService.getProductById(id).catch(() => null)),
        )
        if (cancelled) return
        const productsById: Record<string, Product> = Object.fromEntries(
          products.filter((p): p is Product => Boolean(p)).map((p) => [p.id, p]),
        )
        const vendidas = rowsFromSales(openSales, productsById, priceMap)
        openSalesRef.current = openSales

        setRows({ ...EMPTY_ROWS, bag, vendidas })
      })
      .catch((err) => {
        console.error('Erro ao carregar devolução:', err)
        if (!cancelled) {
          setLoadError(
            'Não foi possível carregar os dados da devolução. Verifique a sessão e tente novamente.',
          )
          toast.error('Erro ao carregar dados da devolução.')
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [resellerId, loadAttempt])

  // ---------------------------------------------------------------------
  // Sessão no banco: carregar e aplicar sobre as rows (Bloco B).
  // Roda DEPOIS da carga de dados: primeiro as rows nascem do estoque/vendas,
  // depois a sessão aberta (qualquer usuário/dispositivo) é mesclada por cima
  // (applySessionToRows). Sem sessão no banco, importa o rascunho local da
  // conferência anterior via rota import-local (só importa se não houver
  // sessão open no banco).
  // ---------------------------------------------------------------------
  useEffect(() => {
    if (!resellerId || isLoading) return
    let cancelled = false
    ;(async () => {
      try {
        let loaded = await loadSession()
        // Primeira abertura: sem sessão open no banco, importa o rascunho antigo
        // do localStorage (rota import-local — o hook recusa se já houver sessão
        // open, evitando sobrescrever o trabalho de outro usuário/dispositivo).
        if (!loaded?.session) {
          const imported = await returnSession.importLegacyDraftIfEmpty()
          if (cancelled) return
          if (imported) loaded = await loadSession()
        }
        if (cancelled) return
        const session = loaded?.session || null
        if (session) {
          setRows((prev) => applySessionToRows(prev, session.pieces))
        }
      } catch {
        /* sessão é opcional: falha não bloqueia a conferência */
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resellerId, isLoading])

  // ---------------------------------------------------------------------
  // Posse total por produto (validação: devolver não passa do saldo em posse)
  // ---------------------------------------------------------------------
  const possessionQtyByProduct = useMemo(() => {
    const map = new Map<string, number>()
    for (const item of stockItems) {
      if (item.quantity > 0) {
        map.set(item.product, (map.get(item.product) || 0) + item.quantity)
      }
    }
    return map
  }, [stockItems])

  const bagQtyByProduct = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of rows.bag) {
      map.set(row.productId, (map.get(row.productId) || 0) + row.qty)
    }
    return map
  }, [rows.bag])

  // ---------------------------------------------------------------------
  // Remanejamento entre tabelas (com validação de saldo da posse)
  // ---------------------------------------------------------------------
  const handleMove = useCallback(
    (from: DevolutionBucket, key: string, to: DevolutionBucket) => {
      setRows((prev) => {
        const row = prev[from].find((item) => item.key === key)
        if (!row || from === to) return prev
        if (to === 'bag') {
          const posse = possessionQtyByProduct.get(row.productId) || 0
          const atual = bagQtyByProduct.get(row.productId) || 0
          if (atual + row.qty > posse) {
            const msg = `${row.code || row.description}: devolver não pode passar do saldo em posse (${posse} un.).`
            setScanAlert(msg)
            void playScanFeedback(audioFlagsRef.current, 'failed', row.code)
            toast.error(msg)
            return prev
          }
        }
        const next = moveDevolutionRows(prev, from, key, to)
        queueChange(next, [
          {
            action: 'move',
            productId: row.productId,
            productCode: row.code,
            productName: row.description,
            fromBucket: from,
            toBucket: to,
            detail: `${row.qty} un.`,
          },
        ])
        return next
      })
    },
    [possessionQtyByProduct, bagQtyByProduct, audioFlagsRef, queueChange],
  )

  const handleToggleCharge = useCallback(
    (key: string) => {
      setRows((prev) => {
        const next = toggleDevolutionCharge(prev, key)
        const row = next.extraviado.find((item) => item.key === key)
        if (!row) return prev
        queueChange(next, [
          {
            action: 'charge',
            productId: row.productId,
            productCode: row.code,
            productName: row.description,
            detail: (row.charged ?? true) ? 'Cobrar extravio' : 'Não cobrar extravio',
          },
        ])
        return next
      })
    },
    [queueChange],
  )

  // ---------------------------------------------------------------------
  // Leitura (scanner por burst OU digitação manual + Enter)
  // ---------------------------------------------------------------------
  const processScan = useCallback(
    async (raw: string) => {
      const code = String(raw || '').trim()
      if (!code || isProcessingScan) return
      setScanAlert(null)
      setAmbiguousOptions(null)
      setIsProcessingScan(true)
      try {
        const resolved = await productService.resolveBarcode(code).catch(() => null)
        const product =
          resolved && resolved.matched && !resolved.ambiguous ? resolved.product : null

        // v0.0.406: resposta AMBÍGUA — lista as opções (produto/variação real)
        // para o usuário escolher. Nunca exibir "Código não encontrado" quando
        // o resolvedor disse que o código existe (a) em múltiplos registros ou
        // (b) com variações reais em product_variations.
        if (
          resolved &&
          resolved.ambiguous &&
          Array.isArray(resolved.variations) &&
          resolved.variations.length > 0
        ) {
          setAmbiguousOptions({
            code: resolved.code || code,
            message:
              resolved.message ||
              `O código ${code} possui múltiplas opções. Selecione a peça correta.`,
            options: resolved.variations,
          })
          setScanInput(code)
          void playScanFeedback(audioFlagsRef.current, 'notFound', code)
          return
        }

        if (!product) {
          const msg = `Código "${code}" não encontrado.`
          setScanAlert(msg)
          setScanInput(code)
          void playScanFeedback(audioFlagsRef.current, 'notFound', code)
          return
        }

        // Preenche o campo com o código completo lido (leitor ou manual).
        setScanInput(product.code || code)

        // Peça da maleta (posse): linha da tabela bag com saldo para este produto.
        const bagRow =
          rows.bag.find((item) => item.productId === product.id && item.qty > 0) ||
          rows.bag.find((item) => item.productId === product.id)

        if (!bagRow || bagRow.qty <= 0) {
          const soldSomewhere = rows.vendidas.some((item) => item.productId === product.id)
          const msg = soldSomewhere
            ? `${bagRow?.code || product.code}: não há saldo em posse — conste na tabela Vendidas.`
            : `${bagRow?.code || product.code}: não há saldo em posse nesta revendedora.`
          setScanAlert(msg)
          void playScanFeedback(audioFlagsRef.current, 'failed', product.code || code)
          return
        }

        // Foto/nome preferem o produto da posse (com expand das categorias).
        const stockProduct =
          stockItems.find((it) => it.product === product.id && it.quantity > 0)?.expand?.product ||
          product
        const piece: DevolutionRow = {
          ...bagRow,
          qty: 1,
          photo: bagRow.photo || null,
          description: bagRow.description || getProductFullName(stockProduct) || 'Joia',
        }

        setLastPiece({
          photo: piece.photo,
          nome: piece.description,
          codigo: piece.code,
          preco: piece.price,
        })

        setRows((prev) => {
          const bag = prev.bag
            .map((item) => (item.key === bagRow.key ? { ...item, qty: item.qty - 1 } : item))
            .filter((item) => item.qty > 0)
          const devolvidos = [...prev.devolvidos]
          const existing = devolvidos.findIndex((item) => item.key === piece.key)
          if (existing >= 0) {
            devolvidos[existing] = { ...devolvidos[existing], qty: devolvidos[existing].qty + 1 }
          } else {
            devolvidos.push(piece)
          }
          const next = { ...prev, bag, devolvidos }
          queueChange(next, [
            {
              action: 'move',
              productId: piece.productId,
              productCode: piece.code,
              productName: piece.description,
              fromBucket: 'bag',
              toBucket: 'devolvidos',
              detail: 'Leitura de código de barras',
            },
          ])
          return next
        })

        void playScanFeedback(audioFlagsRef.current, 'ok', product.code || code, product)
      } finally {
        setIsProcessingScan(false)
      }
    },
    [rows.bag, rows.vendidas, stockItems, audioFlagsRef, isProcessingScan, queueChange],
  )

  // Captura GLOBAL do leitor físico (rajada ~175ms com Enter virtual).
  useBarcodeUsbScanner((code) => void processScan(code), { minLength: SCAN_MIN_LENGTH })

  // v0.0.406: usuário escolheu uma opção do quadro de ambiguidade — a peça é
  // debitada como se tivesse sido lida pelo código completo da opção.
  const handleChooseAmbiguous = useCallback(
    (opt: AmbiguousOption) => {
      setAmbiguousOptions(null)
      setScanInput(opt.code || ambiguousOptions?.code || '')
      setScanAlert(null)
      const full = opt.code || ambiguousOptions?.code || ''
      if (full) void processScan(full)
    },
    [ambiguousOptions, processScan],
  )

  // ---------------------------------------------------------------------
  // Busca por nome ou código na lista da maleta
  // ---------------------------------------------------------------------
  const [searchText, setSearchText] = useState('')
  const bagList = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    if (!q) return rows.bag
    return rows.bag.filter((row) => {
      const hay = `${row.code || ''} ${row.description || ''} ${row.variacao || ''} ${
        row.barcode || ''
      }`.toLowerCase()
      return hay.includes(q) || (digitsOf(q) && digitsOf(row.code).includes(digitsOf(q)))
    })
  }, [rows.bag, searchText])

  const bagQty = useMemo(() => rows.bag.reduce((acc, row) => acc + row.qty, 0), [rows.bag])
  const bagValue = useMemo(
    () => rows.bag.reduce((acc, row) => acc + row.qty * row.price, 0),
    [rows.bag],
  )
  const financeLocked = bagQty > 0
  const [commissionPct, setCommissionPct] = useState(40)
  const [isFinalizing, setIsFinalizing] = useState(false)
  // C3: impressão Romaneio/Termo com o estado atual das tabelas.
  const [isPrintOpen, setIsPrintOpen] = useState(false)

  // Comissão inicial: a cadastrada da revendedora, quando couber nas opções.
  useEffect(() => {
    const rate = reseller?.commission_rate
    if (rate && [30, 35, 40, 45, 50, 55, 60].includes(rate)) setCommissionPct(rate)
  }, [reseller])

  const finance = useMemo(
    () => computeDevolutionFinance(rows, commissionPct, { value: bagValue, qty: bagQty }),
    [rows, commissionPct, bagValue, bagQty],
  )

  // ---------------------------------------------------------------------
  // C3: impressão Romaneio/Termo — modelo com o estado ATUAL das tabelas
  // (maleta / Devolver / Vendidas / Extraviado), com valores.
  // ---------------------------------------------------------------------
  const printModel = useMemo<DevolutionPrintModel>(() => {
    const toRows = (list: DevolutionRow[]): DevolutionPrintModel['groups'][number]['rows'] =>
      list.map((item, i) => ({
        rowKey: item.key || `${item.productId}-${item.variationId || ''}-${i}`,
        code: item.code || item.variationId || '—',
        description: item.description || '—',
        variacao: item.variacao || null,
        qty: item.qty,
        unitPrice: item.price,
        value: Math.round(item.price * item.qty * 100) / 100,
        photo: item.photo || null,
      }))
    const today = new Date().toLocaleDateString('pt-BR')
    return {
      documentTitle: 'Romaneio de Devolução / Conferência',
      code: originDelivery?.code || returnSession.session?.return_ref || '—',
      dateLabel: today,
      resellerName: reseller?.name || '—',
      resellerDocument: reseller?.document || undefined,
      resellerPhone: reseller?.phone || undefined,
      resellerCity: reseller?.city || undefined,
      resellerState: reseller?.state || undefined,
      groups: [
        { label: 'Peças na maleta (em posse)', rows: toRows(rows.bag) },
        { label: 'Devolver', valueClass: 'text-emerald-700', rows: toRows(rows.devolvidos) },
        { label: 'Vendidas', rows: toRows(rows.vendidas) },
        {
          label: 'Extraviado',
          valueClass: 'text-red-700',
          rows: toRows(rows.extraviado),
        },
      ],
      financeLines: [
        { label: 'Valor em posse (maleta)', value: formatCurrency(finance.bagTotalValue) },
        { label: 'Vendidas — devido (c/ comissão)', value: formatCurrency(finance.soldDueValue) },
        { label: 'Extraviadas cobradas', value: formatCurrency(finance.lostChargedValue) },
        { label: 'Valor pendente de devolução', value: formatCurrency(finance.pendingValue) },
        { label: 'Total devido', value: formatCurrency(finance.dueValue), highlight: true },
      ],
      // v0.0.423: destaques grandes + "Maletas cobertas" no resumo.
      coveredBagsLabel: coveredBags || undefined,
      highlights: [
        {
          label: 'Comissão',
          value: `${commissionPct}%`,
        },
        {
          label: 'Total do acerto',
          value: formatCurrency(finance.dueValue),
        },
        {
          label: 'Lucro da revendedora',
          value: formatCurrency(finance.dueValue * (1 - commissionPct / 100)),
        },
      ],
      termText: undefined,
    }
  }, [rows, reseller, originDelivery, returnSession.session, finance, commissionPct, coveredBags])

  // ---------------------------------------------------------------------
  // Fechamento: processReturn com comissão + pagamentos da sessão
  // ---------------------------------------------------------------------
  const handleFinalize = useCallback(
    async (payments: PaymentEntry[]) => {
      if (bagQty > 0) {
        toast.error('A maleta ainda possui peças pendentes de destinação.')
        return
      }
      if (!resellerId) return
      setIsFinalizing(true)
      try {
        const intactSaleIds = computeIntactSaleIds(rows.vendidas, openSalesRef.current)
        const res = await resellerStockService.processReturn({
          reseller_id: resellerId,
          items: buildReturnItemsPayload(rows, intactSaleIds),
          commission_rate: commissionPct,
          sale_ids: intactSaleIds,
          delivery_id: deliveryRef.current?.id,
          delivery_code: deliveryRef.current?.code,
          payments: payments.map((p) => ({
            method: p.method,
            amount: p.amount,
            paid_at: p.paid_at,
          })),
        })
        const pendMsg =
          res.balance_due > 0.009
            ? ` Pendência de ${formatCurrency(res.balance_due)} registrada para pagamento.`
            : ' Acerto totalmente quitado.'
        toast.success(`Devolução ${res.code} finalizada.${pendMsg}`)
        // A sessão no banco registra o acerto finalizado (status finalized +
        // return_ref), para que a lista "Acertos anteriores" o encontre.
        await finalizeSession(res.return_id, `Acerto ${res.code} finalizado`)
        setRows(EMPTY_ROWS)
        setLastPiece(null)
        setLoadAttempt((attempt) => attempt + 1)
      } catch (err: unknown) {
        console.error('Erro ao finalizar devolução:', err)
        toast.error(getBackendErrorMessage(err))
      } finally {
        setIsFinalizing(false)
      }
    },
    [rows, bagQty, resellerId, commissionPct, finalizeSession],
  )

  // ---------------------------------------------------------------------
  // Estados vazios / carregamento
  // ---------------------------------------------------------------------
  if (!resellerId) {
    return (
      <div className="py-16 text-center text-xs text-[#8C8275] max-w-md mx-auto space-y-2">
        <p>Nenhuma revendedora selecionada.</p>
        <p className="text-[11px]">
          Abra a devolução pelo card da revendedora na página{' '}
          <Link to="/revendedoras" className="text-[#7A5C2E] font-bold underline">
            Revendedoras
          </Link>
          .
        </p>
      </div>
    )
  }

  // ---------------------------------------------------------------------
  // Aviso não-bloqueante: sessão aberta/atualizada por outro usuário
  // ---------------------------------------------------------------------
  const sessionWarning = returnSession.openedByOtherNotice

  return (
    <div className="max-w-7xl mx-auto space-y-5 p-4 md:p-6">
      {/* Header */}
      <div className="border-b border-[#E5DFD5] pb-4">
        <Link
          to={`/revendedoras?reseller=${resellerId}`}
          className="text-xs text-[#7A5C2E] hover:text-[#634923] font-medium flex items-center gap-1.5"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Voltar para a ficha da revendedora
        </Link>
        <h2 className="font-serif text-xl font-bold text-[#2D2A26] flex items-center gap-2 mt-2">
          <RotateCcw className="h-5 w-5 text-[#7A5C2E]" />
          Devolução — {reseller?.name || '...'}
        </h2>
        <p className="text-xs text-[#6B655E] mt-1">
          Leia ou digite o código de cada peça devolvida. Vendidas no PDV e extravios ficam nas
          tabelas abaixo.
        </p>
      </div>

      {/* C3: impressão Romaneio/Termo com o estado atual das tabelas */}
      <div className="flex justify-end">
        <Button
          size="sm"
          variant="outline"
          onClick={() => setIsPrintOpen(true)}
          className="text-xs border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8]"
        >
          <Printer className="h-3.5 w-3.5" /> Imprimir
        </Button>
      </div>

      {isLoading ? (
        <div className="py-16 text-center text-xs text-[#8C8275] flex items-center justify-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" /> Carregando devolução...
        </div>
      ) : (
        <>
          {loadError && (
            <div className="p-4 rounded-xl border border-red-300 bg-red-50 flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between">
              <div className="text-xs text-red-800">
                <strong>Falha ao carregar a devolução.</strong>
                <br />
                {loadError}
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setLoadAttempt((attempt) => attempt + 1)}
                className="border-red-300 text-red-700"
              >
                <RefreshCw className="h-3.5 w-3.5 mr-1" />
                Tentar novamente
              </Button>
            </div>
          )}

          {/* Aviso de sessão aberta por outro usuário (não bloqueante) */}
          {sessionWarning && (
            <div
              role="status"
              className="p-3 rounded-xl border border-amber-300 bg-amber-50 flex items-center gap-2"
            >
              <Users className="h-4 w-4 text-amber-600 shrink-0" aria-hidden="true" />
              <span className="text-xs text-amber-900 font-semibold">{sessionWarning}</span>
              <span className="text-[10px] text-amber-800 font-normal">
                — as posições abaixo já foram mescladas com o que essa pessoa deixou salvo.
              </span>
            </div>
          )}

          {/* Histórico de ações da sessão (data/hora do servidor + autor) */}
          <ReturnSessionEventLog events={returnSession.events} />
        </>
      )}

      {/* 1) Retorno sonoro da leitura */}
      <ScanAudioSelector value={audioFlags} onChange={changeAudioFlags} />

      {/* 2) Campo de código: digitação manual OU leitor por burst (global) */}
      <Card className="border-[#C6A664]/60 bg-[#FDFBF7]">
        <CardContent className="p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#7A5C2E] flex items-center gap-1.5">
              <Barcode className="h-4 w-4" />
              Código da peça
              <span className="text-[10px] font-normal text-[#2E7D4F] bg-emerald-100 px-1.5 py-0.5 rounded">
                Leitor ativo em toda a página
              </span>
            </span>
            <span className="text-[10px] text-[#6B655E]">
              Basta disparar o leitor — ou digite e pressione Enter
            </span>
          </div>
          <div className="relative">
            <Barcode className="absolute left-3 top-3 h-4 w-4 text-[#7A5C2E]" />
            <Input
              value={scanInput}
              onChange={(e) => setScanInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  // Enter do LEITOR já foi processado pelo hook global
                  // (defaultPrevented): a rajada vem completa pelo onScan.
                  if (e.defaultPrevented) return
                  e.preventDefault()
                  void processScan(scanInput)
                }
              }}
              placeholder="Digite o código e pressione Enter..."
              className="pl-9 text-sm bg-white border-[#C6A664] focus-visible:ring-[#7A5C2E] font-mono h-10"
              aria-label="Código de barras da peça"
              autoComplete="off"
              inputMode="numeric"
            />
            {isProcessingScan && (
              <Loader2 className="absolute right-3 top-3 h-4 w-4 text-[#7A5C2E] animate-spin" />
            )}
          </div>
          {scanAlert && (
            <div
              role="alert"
              className="p-2 rounded-lg bg-red-100 border border-red-300 text-red-900 text-xs font-semibold flex items-center gap-2"
            >
              <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
              <span>{scanAlert}</span>
            </div>
          )}
          {ambiguousOptions && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-amber-50 border border-[#C6A664] text-[#2D2A26] text-xs space-y-2"
            >
              <p className="font-bold flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-[#7A5C2E] shrink-0" />
                {ambiguousOptions.message}
              </p>
              <ul className="divide-y divide-[#E5DFD5]">
                {ambiguousOptions.options.map((opt, idx) => (
                  <li key={opt.variation_id || opt.id + '-' + idx} className="py-1.5">
                    <button
                      type="button"
                      onClick={() => handleChooseAmbiguous(opt)}
                      className="w-full text-left px-2 py-1.5 rounded-md hover:bg-[#F3EAD8] focus-visible:outline-2 focus-visible:outline-[#7A5C2E] flex items-center justify-between gap-2"
                    >
                      <span className="min-w-0">
                        <span className="block font-bold truncate">
                          {opt.description || 'Joia'}
                          {opt.variacao ? (
                            <span className="font-normal text-[#6B655E]"> — {opt.variacao}</span>
                          ) : null}
                        </span>
                        <span className="block text-[10px] text-[#6B655E] font-mono">
                          {opt.code || ambiguousOptions.code}
                          {opt.variation_sku ? ' · ' + opt.variation_sku : ''}
                          {typeof opt.quantity === 'number'
                            ? ' · ' + opt.quantity + ' un. dispon.'
                            : ''}
                        </span>
                      </span>
                      <span className="font-bold text-[#7A5C2E] shrink-0">
                        {formatCurrency(opt.selling_price || 0)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 3+4) Duas colunas: quadrado + lista da maleta | Devolvidos */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Quadrado grande: última peça lida (sempre quadrada e centralizada) */}
            <div className="rounded-xl border border-[#E5DFD5] bg-white p-3 flex items-center justify-center">
              <div className="w-full max-w-[280px] aspect-square rounded-lg overflow-hidden bg-[#FDFBF7] border border-[#E5DFD5] flex items-center justify-center">
                {lastPiece?.photo ? (
                  <img
                    src={lastPiece.photo}
                    alt={lastPiece.nome || 'Última peça lida'}
                    width={280}
                    height={280}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex flex-col items-center gap-2 text-[#A8A196] p-4 text-center">
                    <Package className="h-10 w-10 text-[#C6A664]" aria-hidden="true" />
                    <span className="text-xs">Leia uma peça para vê-la aqui</span>
                  </div>
                )}
              </div>
            </div>
            {/* Nome + código + preço da última peça */}
            <div className="rounded-xl border border-[#E5DFD5] bg-white p-4 flex flex-col justify-center gap-2 min-h-[200px]">
              {lastPiece ? (
                <>
                  <p className="font-serif text-base font-bold text-[#2D2A26] leading-snug">
                    {lastPiece.nome}
                  </p>
                  <p className="text-sm font-mono font-bold text-[#7A5C2E]">
                    {lastPiece.codigo || '—'}
                  </p>
                  <p className="text-lg font-bold text-[#2D2A26]">
                    {formatCurrency(lastPiece.preco)}
                  </p>
                </>
              ) : (
                <p className="text-xs text-[#8C8275]">
                  Nenhuma peça lida ainda. Os dados da última leitura (nome, código e preço da
                  maleta de origem) aparecem aqui.
                </p>
              )}
            </div>
          </div>

          {/* Lista da maleta: busca + pendentes (só posse, nunca vendidas) */}
          <DevolutionTable
            title={`Peças na maleta (${bagQty})`}
            subtitle="Pendentes de destinação — valor total em posse na maleta de origem"
            bucket="bag"
            rows={bagList}
            onMove={handleMove}
            badge={
              <span className="text-[11px] font-bold text-[#7A5C2E]">
                {formatCurrency(bagValue)}
              </span>
            }
            emptyText={
              rows.bag.length === 0
                ? 'Nenhuma peça em posse nesta revendedora.'
                : 'Nenhuma peça da maleta corresponde à busca.'
            }
            moveOrder={['devolvidos', 'vendidas', 'extraviado']}
          />
          <div className="relative">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-[#A8A196]" />
            <Input
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Buscar na maleta por nome ou código..."
              className="pl-9 text-xs bg-white"
              aria-label="Buscar peça na maleta por nome ou código"
            />
          </div>
        </div>

        {/* Coluna direita: Devolvidos */}
        <div className="lg:col-span-5">
          <DevolutionTable
            title={`Devolver (${rows.devolvidos.reduce((acc, r) => acc + r.qty, 0)})`}
            subtitle="Peças lidas nesta sessão — voltam ao estoque físico ao finalizar"
            bucket="devolvidos"
            rows={rows.devolvidos}
            onMove={handleMove}
            emptyText="Leia uma peça ou mova da maleta para cá."
            moveOrder={['bag', 'vendidas', 'extraviado']}
          />
        </div>
      </div>

      {/* Vendidas: PDV concluído ainda não acertado */}
      <DevolutionTable
        title={`Vendidas (${rows.vendidas.reduce((acc, r) => acc + r.qty, 0)})`}
        subtitle="Vendas concluídas no PDV desta revendedora, ainda não acertadas"
        bucket="vendidas"
        rows={rows.vendidas}
        onMove={handleMove}
        emptyText="Nenhuma venda do PDV pendente de acerto."
        moveOrder={['bag', 'devolvidos', 'extraviado']}
      />

      {/* Extraviado: cobrar ou não cobrar */}
      <DevolutionTable
        title={`Extraviado (${rows.extraviado.reduce((acc, r) => acc + r.qty, 0)})`}
        subtitle="Peças sem destinação — escolha cobrar o valor integral ou não cobrar"
        bucket="extraviado"
        rows={rows.extraviado}
        onMove={handleMove}
        onToggleCharge={handleToggleCharge}
        emptyText="Mova para cá peças perdidas ou não devolvidas."
        moveOrder={['bag', 'devolvidos', 'vendidas']}
      />

      {/* Financeiro: BLOQUEADO enquanto houver peças na maleta */}
      <FinanceiroAcertoCard
        locked={financeLocked}
        lockedBagQty={bagQty}
        resellerName={reseller?.name || ''}
        finance={finance}
        commissionPct={commissionPct}
        onCommissionChange={setCommissionPct}
        onFinalize={handleFinalize}
        isFinalizing={isFinalizing}
      />

      {/* C3: impressão Romaneio/Termo */}
      <DevolutionPrintModal
        isOpen={isPrintOpen}
        model={printModel}
        onClose={() => setIsPrintOpen(false)}
      />
    </div>
  )
}
