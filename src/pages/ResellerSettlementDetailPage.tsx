/**
 * v0.0.413 — Tela "Ver acerto": detalhe em LEITURA de um acerto finalizado
 * (reseller_returns) com as posições salvas em `items`, agrupadas por destino,
 * financeiro, histórico de pagamentos (reseller_settlement_payments) e
 * quitação do saldo via rota settlement-payment (já existente no backend).
 * v0.0.417 — Reabrir acerto (C1): admin/superadmin reabre o acerto finalizado,
 * criando sessão 'open' com as posições do acerto (rota return-session/reopen).
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  ArrowLeft,
  BadgeCheck,
  Barcode,
  CircleAlert,
  Loader2,
  LockOpen,
  Printer,
  RefreshCw,
  Wallet,
} from 'lucide-react'
import { toast } from 'sonner'

import { returnSessionService, type SessionPiece } from '@/services/returnSessionService'

import pb from '@/lib/pocketbase/client'
import { useAuth } from '@/contexts/AuthContext'
import { getBackendErrorMessage } from '@/lib/backendErrors'
import { formatCurrency, getProductDisplayPhoto } from '@/lib/formatters'
import type {
  Product,
  Reseller,
  ResellerDelivery,
  ResellerSale,
  ResellerSettlementPayment,
  ResellerReturn,
} from '@/types'
import { buildBagOriginMap, coveredBagsLabel } from '@/lib/resellerDevolution'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { ResellerSettlementPaymentsCard } from '@/components/resellers/SettlementPaymentsCard'
import {
  DevolutionPrintModal,
  type DevolutionPrintModel,
} from '@/components/resellers/DevolutionPrintModal'
import {
  EMPTY_GROUPS,
  buildVendidasFromSales,
  groupReturnPositions,
  isSettled,
  paymentHistoryOf,
  settlementFinancialOf,
  sumGroup,
  type SettlementGroups,
  type SettlementPositionRow,
} from '@/lib/settlementView'

interface GroupBlockProps {
  title: string
  rows: SettlementPositionRow[]
  emptyText: string
  valueClass: string
}

function GroupBlock({ title, rows, emptyText, valueClass }: GroupBlockProps) {
  const total = sumGroup(rows)
  return (
    <Card className="border-[#E5DFD5] bg-white">
      <CardHeader className="pb-2 pt-3 px-4 border-b border-[#E5DFD5] bg-[#FDFBF7]">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-serif text-sm font-bold text-[#2D2A26]">{title}</h3>
          <span className={`text-xs font-bold ${valueClass}`}>
            {total.qty} peça(s) · {formatCurrency(total.value)}
          </span>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {rows.length === 0 ? (
          <p className="px-4 py-3 text-xs text-[#8C8275]">{emptyText}</p>
        ) : (
          <ul className="divide-y divide-[#E5DFD5]">
            {rows.map((r, i) => (
              <li
                key={`${r.product_id}-${r.code}-${i}`}
                className="flex items-center gap-3 px-4 py-2.5"
              >
                {r.photo ? (
                  <img
                    src={r.photo}
                    alt={`Foto de ${r.description || r.code}`}
                    width={40}
                    height={40}
                    className="h-10 w-10 rounded-md object-cover border border-[#E5DFD5] shrink-0"
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    className="h-10 w-10 rounded-md bg-[#F5F3EE] border border-[#E5DFD5] flex items-center justify-center shrink-0"
                  >
                    <Barcode className="h-4 w-4 text-[#8C8275]" />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-[#2D2A26] truncate">
                    {r.description || r.code || 'Peça sem descrição'}
                  </p>
                  <p className="text-[11px] text-[#8C8275] truncate">
                    {r.code}
                    {r.variacao || r.variation_sku ? ` · ${r.variacao || r.variation_sku}` : ''}
                  </p>
                </div>
                <span className="text-xs text-[#6B655E] shrink-0">{r.qty}x</span>
                <span className="text-xs font-bold text-[#2D2A26] w-24 text-right shrink-0">
                  {formatCurrency(r.value)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

export default function ResellerSettlementDetailPage() {
  const { returnId = '' } = useParams<{ returnId: string }>()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { canManageInternal, isAdmin } = useAuth()

  const [ret, setRet] = useState<ResellerReturn | null>(null)
  const [payments, setPayments] = useState<ResellerSettlementPayment[]>([])
  const [sales, setSales] = useState<ResellerSale[]>([])
  const [reseller, setReseller] = useState<Reseller | null>(null)
  const [productsById, setProductsById] = useState<Map<string, Product>>(new Map())
  // v0.0.423: maletas da revendedora — para "Maletas cobertas" na impressão.
  const [deliveries, setDeliveries] = useState<ResellerDelivery[]>([])
  const [returnsList, setReturnsList] = useState<ResellerReturn[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [isReopening, setIsReopening] = useState(false)
  const [printModel, setPrintModel] = useState<DevolutionPrintModel | null>(null)
  const [isPrintOpen, setIsPrintOpen] = useState(false)

  const backTo = searchParams.get('from') || '/revendedoras/devolucoes-pendencias'
  const backToWithReseller =
    reseller?.id && !backTo.includes('reseller=')
      ? `${backTo}${backTo.includes('?') ? '&' : '?'}reseller=${reseller.id}`
      : backTo

  const load = useCallback(async () => {
    if (!returnId) return
    setIsLoading(true)
    setLoadError(null)
    try {
      const record = await pb.collection('reseller_returns').getOne<ResellerReturn>(returnId, {
        expand: 'reseller',
      })
      setRet(record)
      if (record.expand?.reseller) setReseller(record.expand.reseller)
      try {
        const list = await pb.collection('reseller_settlement_payments').getList(1, 200, {
          filter: `return_ref="${returnId}"`,
          sort: 'paid_at,created',
        })
        setPayments(list.items as unknown as ResellerSettlementPayment[])
      } catch {
        setPayments([])
      }
      try {
        const salesList = await pb.collection('reseller_sales').getList(1, 200, {
          filter: `settlement_return="${returnId}"`,
        })
        setSales(salesList.items as unknown as ResellerSale[])
      } catch {
        setSales([])
      }
      // v0.0.423: maletas + retornos da revendedora (origem das peças do acerto).
      try {
        const [dl, rl] = await Promise.all([
          pb
            .collection('reseller_deliveries')
            .getFullList({ filter: `reseller="${record.reseller}"` }),
          pb
            .collection('reseller_returns')
            .getFullList({ filter: `reseller="${record.reseller}"` }),
        ])
        setDeliveries(dl as unknown as ResellerDelivery[])
        setReturnsList(rl as unknown as ResellerReturn[])
      } catch {
        setDeliveries([])
        setReturnsList([])
      }
    } catch (err) {
      setLoadError(getBackendErrorMessage(err) || 'Acerto não encontrado.')
    } finally {
      setIsLoading(false)
    }
  }, [returnId])

  useEffect(() => {
    load()
  }, [load])

  const groups: SettlementGroups = useMemo(() => {
    if (!ret) return EMPTY_GROUPS
    const fromItems = groupReturnPositions(ret.items)
    const vendidas =
      fromItems.vendidas.length > 0 ? fromItems.vendidas : buildVendidasFromSales(sales)
    return { ...fromItems, vendidas }
  }, [ret, sales])

  const financial = useMemo(() => settlementFinancialOf(ret), [ret])
  const history = useMemo(() => paymentHistoryOf(payments), [payments])

  // v0.0.423: lucro da revendedora = (vendidas + extraviadas cobradas) pela
  // fórmula da v0.0.421 — valor da maleta − comissão; extraviadas não cobradas
  // e devolvidas não geram cobrança.
  const resellerProfit = useMemo(() => {
    if (!ret) return 0
    const pct = Number(ret.commission_rate ?? 0) || 0
    const charged = [...groups.vendidas, ...groups.extraviadasCobradas]
    return (
      Math.round(charged.reduce((acc, r) => acc + (r.value || 0) * (1 - pct / 100), 0) * 100) / 100
    )
  }, [ret, groups])

  // v0.0.423: peça → maletas de origem (sem excluir a maleta deste acerto,
  // pois é ela que entregou as peças listadas) + rótulo "Maletas cobertas".
  const originMap = useMemo(() => buildBagOriginMap(deliveries, []), [deliveries])
  const coveredBags = useMemo(() => {
    if (!ret) return ''
    return coveredBagsLabel(
      originMap,
      [
        ...groups.devolvidas,
        ...groups.vendidas,
        ...groups.extraviadasCobradas,
        ...groups.extraviadasNaoCobradas,
      ].map((r) => ({ productId: r.product_id, variationId: r.variation_sku })),
    )
  }, [ret, originMap, groups])

  // Resolve fotos das peças: busca os produtos citados nas posições e guarda a
  // foto de exibição (photos[0] via arquivo PB ou image_url externo). Quando
  // há muitos ids, busca em lotes pela API normal (filter OR).
  const photoUrls = useMemo(() => {
    const map = new Map<string, string | null>()
    for (const rows of Object.values(groups)) {
      for (const r of rows) {
        if (!r.product_id || map.has(r.product_id)) continue
        const p = productsById.get(r.product_id)
        map.set(r.product_id, p ? getProductDisplayPhoto(p) || null : null)
      }
    }
    return map
  }, [groups, productsById])

  useEffect(() => {
    const ids = new Set<string>()
    for (const rows of Object.values(groups)) {
      for (const r of rows) if (r.product_id) ids.add(r.product_id)
    }
    const missing = Array.from(ids).filter((id) => !productsById.has(id))
    if (missing.length === 0) return
    let cancelled = false
    pb.collection('products')
      .getFullList({ filter: missing.map((id) => `id="${id}"`).join(' || ') })
      .then((items) => {
        if (cancelled) return
        setProductsById((prev) => {
          const next = new Map(prev)
          for (const p of items as unknown as Product[]) next.set(p.id, p)
          return next
        })
      })
      .catch(() => {
        /* fotos são opcional — sem produto, cai no placeholder */
      })
    return () => {
      cancelled = true
    }
  }, [groups, productsById])

  const decoratedGroups = useMemo<SettlementGroups>(() => {
    const withPhoto = (rows: SettlementPositionRow[]): SettlementPositionRow[] =>
      rows.map((r) => {
        const stockUrl = r.photo
        if (stockUrl) return r
        const url = photoUrls.get(r.product_id)
        return url ? { ...r, photo: url } : r
      })
    return {
      devolvidas: withPhoto(groups.devolvidas),
      vendidas: withPhoto(groups.vendidas),
      extraviadasCobradas: withPhoto(groups.extraviadasCobradas),
      extraviadasNaoCobradas: withPhoto(groups.extraviadasNaoCobradas),
    }
  }, [groups, photoUrls])

  /** C3: monta o modelo de impressão (Romaneio/Termo) com os dados do acerto. */
  const printDocument = useMemo<DevolutionPrintModel | null>(() => {
    if (!ret) return null
    const toRows = (
      rows: SettlementPositionRow[],
    ): DevolutionPrintModel['groups'][number]['rows'] =>
      rows.map((r, i) => ({
        rowKey: `${r.product_id}-${r.variation_sku || r.variacao || ''}-${i}`,
        code: r.code,
        description: r.description,
        variacao: r.variacao || r.variation_sku || null,
        qty: r.qty,
        unitPrice: r.unit_price,
        value: r.value,
        photo: r.photo,
      }))
    return {
      documentTitle: `Romaneio de Devolução / Acerto ${ret.code || ret.id}`,
      code: ret.code || ret.id,
      dateLabel: ret.created?.slice(0, 10).split('-').reverse().join('/') || '—',
      resellerName: reseller?.name || '—',
      resellerDocument: reseller?.document || undefined,
      resellerPhone: reseller?.phone || undefined,
      resellerCity: reseller?.city || undefined,
      resellerState: reseller?.state || undefined,
      groups: [
        {
          label: 'Devolvidas',
          valueClass: 'text-emerald-700',
          rows: toRows(decoratedGroups.devolvidas),
        },
        { label: 'Vendidas', rows: toRows(decoratedGroups.vendidas) },
        {
          label: 'Extraviadas cobradas',
          valueClass: 'text-red-700',
          rows: toRows(decoratedGroups.extraviadasCobradas),
        },
        {
          label: 'Extraviadas não cobradas',
          valueClass: 'text-[#8C8275]',
          rows: toRows(decoratedGroups.extraviadasNaoCobradas),
        },
      ],
      financeLines: [
        { label: 'Total do acerto', value: formatCurrency(financial.totalDue) },
        { label: 'Total pago', value: formatCurrency(financial.totalPaid) },
        { label: 'Saldo em aberto', value: formatCurrency(financial.balanceDue), highlight: true },
      ],
      // v0.0.423: destaques grandes + "Maletas cobertas" no resumo.
      coveredBagsLabel: coveredBags || undefined,
      highlights: [
        {
          label: 'Comissão',
          value: `${ret.commission_rate ?? 0}%`,
        },
        {
          label: 'Total do acerto',
          value: formatCurrency(financial.totalDue),
        },
        {
          label: 'Lucro da revendedora',
          value: formatCurrency(resellerProfit),
        },
      ],
    }
  }, [ret, reseller, decoratedGroups, financial, coveredBags, resellerProfit])

  /** C1: reabre o acerto finalizado — cria sessão 'open' com as posições. */
  const handleReopen = useCallback(async () => {
    if (!ret || isReopening) return
    setIsReopening(true)
    try {
      // Semeia a sessão com as posições do acerto (devolvidas + extraviadas),
      // já que o backend grava exatamente o array enviado.
      const seeded: SessionPiece[] = []
      for (const row of groups.devolvidas) {
        seeded.push({
          key: `${row.product_id}::${row.variation_sku || ''}`,
          productId: row.product_id,
          code: row.code,
          description: row.description,
          variationId: row.variation_sku || '',
          bucket: 'devolvidos',
          qty: row.qty,
          price: row.unit_price,
          photo: row.photo,
          origin: 'posse',
          saleIds: [],
        })
      }
      for (const row of groups.extraviadasCobradas) {
        seeded.push({
          key: `${row.product_id}::${row.variation_sku || ''}`,
          productId: row.product_id,
          code: row.code,
          description: row.description,
          variationId: row.variation_sku || '',
          bucket: 'extraviado',
          qty: row.qty,
          price: row.unit_price,
          photo: row.photo,
          origin: 'posse',
          saleIds: [],
          charged: true,
        })
      }
      for (const row of groups.extraviadasNaoCobradas) {
        seeded.push({
          key: `${row.product_id}::${row.variation_sku || ''}`,
          productId: row.product_id,
          code: row.code,
          description: row.description,
          variationId: row.variation_sku || '',
          bucket: 'extraviado',
          qty: row.qty,
          price: row.unit_price,
          photo: row.photo,
          origin: 'posse',
          saleIds: [],
          charged: false,
        })
      }
      await returnSessionService.reopen({
        returnId: ret.id,
        pieces: seeded,
      })
      toast.success(
        `Acerto ${ret.code || ''} reaberto. Continue na página de Devolução da revendedora.`,
      )
      navigate(
        reseller?.id
          ? `/revendedoras/devolucao?reseller=${reseller.id}`
          : '/revendedoras/devolucoes-pendencias',
      )
    } catch (err) {
      toast.error(getBackendErrorMessage(err) || 'Falha ao reabrir o acerto.')
    } finally {
      setIsReopening(false)
    }
  }, [ret, isReopening, navigate, reseller, groups])

  const handlePaid = useCallback(
    (totalPaid: number, balanceDue: number, financialStatus: string) => {
      setRet((prev) =>
        prev
          ? {
              ...prev,
              total_paid: totalPaid,
              balance_due: balanceDue,
              financial_status: financialStatus as ResellerReturn['financial_status'],
            }
          : prev,
      )
      load()
    },
    [load],
  )

  if (isLoading) {
    return (
      <div className="py-10 flex items-center justify-center gap-2 text-xs text-[#8C8275]">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        Carregando acerto...
      </div>
    )
  }

  if (loadError || !ret) {
    return (
      <div className="max-w-md mx-auto py-16 text-center space-y-3">
        <CircleAlert className="h-8 w-8 mx-auto text-[#B3261E]" aria-hidden="true" />
        <p className="text-sm text-[#6B655E]">{loadError || 'Acerto não encontrado.'}</p>
        <Button size="sm" variant="outline" onClick={() => navigate(backToWithReseller)}>
          <ArrowLeft className="h-3.5 w-3.5" /> Voltar
        </Button>
      </div>
    )
  }

  const totalQty =
    groups.devolvidas.reduce((a, r) => a + r.qty, 0) +
    groups.vendidas.reduce((a, r) => a + r.qty, 0) +
    groups.extraviadasCobradas.reduce((a, r) => a + r.qty, 0) +
    groups.extraviadasNaoCobradas.reduce((a, r) => a + r.qty, 0)
  const totalValue =
    sumGroup(groups.devolvidas).value +
    sumGroup(groups.vendidas).value +
    sumGroup(groups.extraviadasCobradas).value +
    sumGroup(groups.extraviadasNaoCobradas).value
  const settled = isSettled(financial)

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Cabeçalho */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#E5DFD5] pb-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Barcode className="h-5 w-5 text-[#7A5C2E]" aria-hidden="true" />
            <h1 className="font-serif text-2xl font-bold tracking-tight text-[#2D2A26]">
              Acerto {ret.code || ret.id}
            </h1>
            {settled ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 text-emerald-800 px-2.5 py-0.5 text-[11px] font-bold border border-emerald-300">
                <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />
                QUITADO
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-800 px-2.5 py-0.5 text-[11px] font-bold border border-amber-300">
                EM ABERTO
              </span>
            )}
          </div>
          <p className="text-xs text-[#6B655E] mt-1">
            {reseller?.name ? (
              <>
                Revendedora <strong>{reseller.name}</strong> ·{' '}
              </>
            ) : null}
            Registrado em {ret.created?.slice(0, 10).split('-').reverse().join('/')}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setIsPrintOpen(true)}
            disabled={!printDocument}
            className="text-xs border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8]"
          >
            <Printer className="h-3.5 w-3.5" /> Imprimir
          </Button>
          {isAdmin && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleReopen()}
              disabled={isReopening}
              className="text-xs border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8]"
            >
              {isReopening ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LockOpen className="h-3.5 w-3.5" />
              )}
              Reabrir acerto
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={load} className="text-xs">
            <RefreshCw className="h-3.5 w-3.5" /> Atualizar
          </Button>
          <Button size="sm" variant="outline" asChild className="text-xs">
            <Link to={backToWithReseller}>
              <ArrowLeft className="h-3.5 w-3.5" /> Voltar
            </Link>
          </Button>
        </div>
      </div>

      {/* Aviso: acerto sem posições salvas (casos antigos) */}
      {totalQty === 0 && (
        <Card className="border-amber-300 bg-amber-50">
          <CardContent className="p-4 flex items-start gap-2">
            <CircleAlert className="h-4 w-4 mt-0.5 text-amber-700 shrink-0" aria-hidden="true" />
            <p className="text-xs text-amber-800">
              Este acerto não tem posições salvas (casos antigos). O financeiro abaixo permanece
              válido; as posições peça a peça não foram registradas.
            </p>
          </CardContent>
        </Card>
      )}

      {/* Financeiro */}
      <Card className="border-[#C6A664] bg-white">
        <CardHeader className="pb-3 border-b border-[#E5DFD5] bg-[#FDFBF7]">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-serif text-sm font-bold text-[#2D2A26] flex items-center gap-2">
              <Wallet className="h-4 w-4 text-[#7A5C2E]" aria-hidden="true" />
              Financeiro do acerto
            </h2>
          </div>
        </CardHeader>
        <CardContent className="p-4 grid grid-cols-2 md:grid-cols-3 gap-3 text-xs">
          <div className="p-2.5 rounded-lg bg-[#FDFBF7] border border-[#E5DFD5]">
            <span className="text-[#6B655E] block">Total do acerto</span>
            <p className="font-bold text-[#2D2A26] text-sm">{formatCurrency(financial.totalDue)}</p>
          </div>
          <div className="p-2.5 rounded-lg bg-[#FDFBF7] border border-[#E5DFD5]">
            <span className="text-[#6B655E] block">Total pago</span>
            <p className="font-bold text-emerald-700 text-sm">
              {formatCurrency(financial.totalPaid)}
            </p>
          </div>
          <div className="p-2.5 rounded-lg bg-[#F3EAD8]/60 border border-[#C6A664]/60">
            <span className="text-[#7A5C2E] font-semibold block">Saldo em aberto</span>
            <p className="font-bold text-[#7A5C2E] text-sm">
              {formatCurrency(financial.balanceDue)}
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Posições por destino */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <GroupBlock
          title="Devolvidas"
          rows={decoratedGroups.devolvidas}
          emptyText="Nenhuma peça devolvida neste acerto."
          valueClass="text-emerald-700"
        />
        <GroupBlock
          title="Vendidas"
          rows={decoratedGroups.vendidas}
          emptyText="Nenhuma venda registrada neste acerto."
          valueClass="text-[#2D2A26]"
        />
        <GroupBlock
          title="Extraviadas cobradas"
          rows={decoratedGroups.extraviadasCobradas}
          emptyText="Nenhuma peça extraviada cobrada."
          valueClass="text-red-700"
        />
        <GroupBlock
          title="Extraviadas não cobradas"
          rows={decoratedGroups.extraviadasNaoCobradas}
          emptyText="Nenhuma peça extraviada sem cobrança."
          valueClass="text-[#8C8275]"
        />
      </div>
      {totalQty > 0 && (
        <p className="text-xs text-[#6B655E]">
          Total geral: {totalQty} peça(s) · {formatCurrency(totalValue)}
        </p>
      )}

      {/* Pagamentos + quitação */}
      <ResellerSettlementPaymentsCard
        returnId={ret.id}
        payments={history}
        balanceDue={financial.balanceDue}
        settled={settled}
        onUpdated={handlePaid}
        canManage={canManageInternal}
      />

      {/* C3: impressão Romaneio/Termo com as posições do acerto */}
      <DevolutionPrintModal
        isOpen={isPrintOpen}
        model={printDocument}
        onClose={() => setIsPrintOpen(false)}
      />
    </div>
  )
}
