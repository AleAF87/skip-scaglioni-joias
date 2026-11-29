import React, { useState, useEffect, useMemo, useCallback } from 'react'
import { ChevronLeft, ChevronRight, Package, RefreshCw } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import pb from '@/lib/pocketbase/client'
import { formatCurrency, formatDateTime, getProductDisplayPhoto } from '@/lib/formatters'
import { toast } from 'sonner'
import type { PeriodRange } from '@/pages/MovimentacoesPage'
import type { ResellerReturn, ResellerReturnItem, SaleItem } from '@/types'

// ─── Tipos internos ───────────────────────────────────────────────────────────

export type FinancialKind = 'all' | 'store_sale' | 'reseller_sale' | 'settlement' | 'return'

type FinancialMovement = {
  id: string
  kind: Exclude<FinancialKind, 'all'>
  created: string
  code: string
  party: string // cliente ou revendedora
  paymentMethod: string
  value: number
  status: string
  /** Apenas para acertos: data real do pagamento (paid_at) */
  paidAt?: string
  /** Apenas para devoluções (abre modal com itens) */
  returnRef?: ResellerReturn
}

const PAYMENT_LABELS: Record<string, string> = {
  cash: 'Dinheiro',
  pix: 'PIX',
  credit_card: 'Cartão de Crédito',
  debit_card: 'Cartão de Débito',
  bank_transfer: 'Transferência Bancária',
  other: 'Outro',
}

const STATUS_LABELS: Record<string, string> = {
  pending: 'Pendente',
  completed: 'Concluída',
  cancelled: 'Cancelada',
  open: 'Aberto',
  partial: 'Parcial',
  settled: 'Quitado',
}

const KIND_LABELS: Record<Exclude<FinancialKind, 'all'>, string> = {
  store_sale: 'Venda Loja',
  reseller_sale: 'Venda Revendedora',
  settlement: 'Acerto/Pagamento',
  return: 'Devolução',
}

const PAGE_SIZE = 20

// ─── Componente ───────────────────────────────────────────────────────────────

interface FinancialMovementsTabProps {
  period: PeriodRange
  search: string
  reloadKey: number
  onReload: () => void
}

export function FinancialMovementsTab({
  period,
  search,
  reloadKey,
  onReload,
}: FinancialMovementsTabProps) {
  const [kindFilter, setKindFilter] = useState<FinancialKind>('all')
  const [paymentFilter, setPaymentFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')

  const [items, setItems] = useState<FinancialMovement[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [page, setPage] = useState(1)

  const [viewReturn, setViewReturn] = useState<ResellerReturn | null>(null)

  // ─── Carregamento ───────────────────────────────────────────────────────────

  const loadMovements = useCallback(async () => {
    setIsLoading(true)
    try {
      const filters: string[] = []
      if (period.start) filters.push(`created >= '${period.start}'`)
      if (period.end) filters.push(`created <= '${period.end}'`)

      const filterStr = filters.length > 0 ? filters.join(' && ') : undefined
      // Acertos usam paid_at como data real do pagamento (não o created do registro)
      const paidAtFilters: string[] = []
      if (period.start) paidAtFilters.push(`paid_at >= '${period.start}'`)
      if (period.end) paidAtFilters.push(`paid_at <= '${period.end}'`)
      const paidAtFilterStr = paidAtFilters.length > 0 ? paidAtFilters.join(' && ') : undefined
      const sort = '-created'

      const [sales, resellerSales, settlements, returns] = await Promise.all([
        pb.collection('sales').getFullList<any>({ filter: filterStr, sort, expand: 'customer' }),
        pb
          .collection('reseller_sales')
          .getFullList<any>({ filter: filterStr, sort, expand: 'reseller,customer' }),
        pb
          .collection('reseller_settlement_payments')
          .getFullList<any>({ filter: paidAtFilterStr, sort, expand: 'reseller,return_ref' }),
        pb.collection('reseller_returns').getFullList<any>({
          filter: filterStr ? `${filterStr} && status != 'cancelled'` : `status != 'cancelled'`,
          sort,
          expand: 'reseller',
        }),
      ])

      const financial: FinancialMovement[] = []

      // 1. Vendas do PDV loja
      for (const s of sales || []) {
        financial.push({
          id: `store:${s.id}`,
          kind: 'store_sale',
          created: s.created,
          code: s.code || '',
          party: s?.expand?.customer?.name || s?.customer_name || 'Consumidor Final',
          paymentMethod: s.payment_method || '',
          value: s.total || 0,
          status: s.status || '',
          returnRef: undefined,
        })
      }

      // 2. Vendas das revendedoras
      for (const s of resellerSales || []) {
        financial.push({
          id: `reseller:${s.id}`,
          kind: 'reseller_sale',
          created: s.created,
          code: s.code || '',
          party: s?.expand?.reseller?.name || s?.customer_name || '—',
          paymentMethod: s.payment_method || '',
          value: s.total || 0,
          status: s.status || '',
        })
      }

      // 3. Acertos/pagamentos de consignação
      // Schema real: reseller, return_ref, method (pix|cash|credit_card|debit_card|bank_transfer|other), amount, paid_at, notes
      for (const st of settlements || []) {
        financial.push({
          id: `settlement:${st.id}`,
          kind: 'settlement',
          created: st.paid_at || st.created,
          paidAt: st.paid_at || '',
          code: st?.expand?.return_ref?.code || '',
          party: st?.expand?.reseller?.name || '—',
          paymentMethod: st?.method || '',
          value: st?.amount ?? 0,
          status: '',
        })
      }

      // 4. Devoluções sem venda
      for (const r of returns || []) {
        financial.push({
          id: `return:${r.id}`,
          kind: 'return',
          created: r.created,
          code: r.code || '',
          party: r?.expand?.reseller?.name || '—',
          paymentMethod: '',
          value: r?.total_returned_qty ?? 0,
          status: r?.status || '',
          returnRef: r as ResellerReturn,
        })
      }

      setItems(financial)
      setPage(1)
    } catch (err) {
      console.error('Erro ao carregar movimentações financeiras:', err)
      toast.error('Erro ao carregar movimentações financeiras.')
    } finally {
      setIsLoading(false)
    }
  }, [period])

  useEffect(() => {
    loadMovements()
  }, [loadMovements, reloadKey])

  // ─── Filtros derivados (aplicados em memória, respeitando totais) ───────────

  const searchLower = (search || '').trim().toLowerCase()

  const filtered = useMemo(() => {
    return items.filter((it) => {
      if (kindFilter !== 'all' && it.kind !== kindFilter) return false

      if (paymentFilter !== 'all') {
        if (it.kind === 'return') return false // devolução não tem forma de pagamento
        if ((it.paymentMethod || '') !== paymentFilter) return false
      }

      if (statusFilter !== 'all' && (it.status || '') !== statusFilter) return false

      if (searchLower) {
        const haystack = `${it.code} ${it.party}`.toLowerCase()
        if (!haystack.includes(searchLower)) return false
      }
      return true
    })
  }, [items, kindFilter, paymentFilter, statusFilter, searchLower])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

  // ─── Totais (respeitam os filtros aplicados) ────────────────────────────────

  const totals = useMemo(() => {
    const byPayment: Record<string, number> = {}
    let totalSold = 0
    let totalSettlements = 0

    for (const it of filtered) {
      if (it.kind === 'return') continue
      if (it.kind === 'settlement') {
        totalSettlements += it.value
        if (it.paymentMethod) {
          byPayment[it.paymentMethod] = (byPayment[it.paymentMethod] || 0) + it.value
        }
        continue
      }
      // Vendas (loja e revendedora): exclui canceladas do total vendido
      if (it.status !== 'cancelled') {
        totalSold += it.value
        if (it.paymentMethod) {
          byPayment[it.paymentMethod] = (byPayment[it.paymentMethod] || 0) + it.value
        }
      }
    }

    return { totalSold, totalSettlements, byPayment }
  }, [filtered])

  const availableStatuses = useMemo(() => {
    const set = new Set<string>()
    for (const it of items) if (it.status) set.add(it.status)
    return Array.from(set)
  }, [items])

  const availablePayments = useMemo(() => {
    const set = new Set<string>()
    for (const it of items) if (it.paymentMethod) set.add(it.paymentMethod)
    return Array.from(set)
  }, [items])

  const handleKindChange = (v: string) => {
    setKindFilter(v as FinancialKind)
    setPage(1)
  }
  const handlePaymentChange = (v: string) => {
    setPaymentFilter(v)
    setPage(1)
  }
  const handleStatusChange = (v: string) => {
    setStatusFilter(v)
    setPage(1)
  }

  // ─── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-4">
      {/* Card de totais */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card className="border-emerald-200 bg-emerald-50/50 shadow-xs">
          <CardContent className="p-4 space-y-1">
            <div className="flex items-center justify-between text-emerald-800">
              <span className="text-xs font-semibold">Total Vendido</span>
              <Package className="h-4 w-4" />
            </div>
            <div className="font-serif text-2xl font-bold text-emerald-950">
              {formatCurrency(totals.totalSold)}
            </div>
            <p className="text-[11px] text-emerald-700">
              Vendas de loja e de revendedoras (canceladas excluídas)
            </p>
          </CardContent>
        </Card>

        <Card className="border-[#C6A664] bg-[#FDFBF7] shadow-xs">
          <CardContent className="p-4 space-y-1">
            <div className="flex items-center justify-between text-[#7A5C2E]">
              <span className="text-xs font-semibold">Total Recebido em Acertos</span>
              <RefreshCw className="h-4 w-4" />
            </div>
            <div className="font-serif text-2xl font-bold text-[#7A5C2E]">
              {formatCurrency(totals.totalSettlements)}
            </div>
            <p className="text-[11px] text-[#6B555E]">Pagamentos de consignação no período</p>
          </CardContent>
        </Card>
      </div>

      {Object.keys(totals.byPayment).length > 0 && (
        <div className="flex flex-wrap gap-2">
          {Object.entries(totals.byPayment).map(([method, value]) => (
            <Badge
              key={method}
              variant="outline"
              className="border-[#E5DFD5] text-[#2D2A26] bg-white"
            >
              {PAYMENT_LABELS[method] || method}: {formatCurrency(value)}
            </Badge>
          ))}
        </div>
      )}

      {/* Filtros de select */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="fin-filtro-tipo">Tipo</Label>
          <Select value={kindFilter} onValueChange={handleKindChange}>
            <SelectTrigger id="fin-filtro-tipo" aria-label="Filtrar por tipo">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os tipos</SelectItem>
              {(Object.keys(KIND_LABELS) as Array<Exclude<FinancialKind, 'all'>>).map((k) => (
                <SelectItem key={k} value={k}>
                  {KIND_LABELS[k]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="fin-filtro-pag">Forma de pagamento</Label>
          <Select value={paymentFilter} onValueChange={handlePaymentChange}>
            <SelectTrigger id="fin-filtro-pag" aria-label="Filtrar por forma de pagamento">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todas as formas</SelectItem>
              {availablePayments.map((p) => (
                <SelectItem key={p} value={p}>
                  {PAYMENT_LABELS[p] || p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="fin-filtro-status">Status</Label>
          <Select value={statusFilter} onValueChange={handleStatusChange}>
            <SelectTrigger id="fin-filtro-status" aria-label="Filtrar por status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os status</SelectItem>
              {availableStatuses.map((s) => (
                <SelectItem key={s} value={s}>
                  {STATUS_LABELS[s] || s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Lista */}
      <Card className="border-[#E5DFD5]">
        <CardHeader className="p-4 border-b border-[#E5DFD5] bg-[#FDFBF7]">
          <CardTitle className="font-serif text-base font-bold text-[#2D2A26]">
            Movimentações Financeiras ({filtered.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          {isLoading ? (
            <p className="py-10 text-center text-xs text-[#8C8275]">Carregando movimentações…</p>
          ) : pageItems.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#8C8275]">
              Nenhuma movimentação no período
            </p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-[#FDFBF7] text-[#6B555E] uppercase font-semibold border-b border-[#E5DFD5]">
                <tr>
                  <th className="py-2.5 px-3">Data/Hora</th>
                  <th className="py-2.5 px-3">Tipo</th>
                  <th className="py-2.5 px-3">Código/Documento</th>
                  <th className="py-2.5 px-3">Cliente/Revendedora</th>
                  <th className="py-2.5 px-3">Forma de Pgto</th>
                  <th className="py-2.5 px-3 text-right">Valor</th>
                  <th className="py-2.5 px-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5DFD5]">
                {pageItems.map((it) => (
                  <tr
                    key={it.id}
                    className={
                      it.kind === 'return'
                        ? 'hover:bg-[#FDFBF7] cursor-pointer'
                        : 'hover:bg-[#FDFBF7]'
                    }
                    onClick={() => it.kind === 'return' && setViewReturn(it.returnRef || null)}
                    title={it.kind === 'return' ? 'Clique para ver os itens devolvidos' : undefined}
                  >
                    <td className="py-2.5 px-3 text-[#6B555E] whitespace-nowrap">
                      {formatDateTime(it.created)}
                    </td>
                    <td className="py-2.5 px-3">
                      <Badge
                        variant="outline"
                        className={
                          it.kind === 'return'
                            ? 'text-[10px] border-amber-300 text-amber-800 bg-amber-50'
                            : 'text-[10px] border-[#E5DFD5] text-[#2D2A26]'
                        }
                      >
                        {KIND_LABELS[it.kind]}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold text-[#7A5C2E]">
                      {it.code || '—'}
                    </td>
                    <td className="py-2.5 px-3 text-[#2D2A26]">{it.party || '—'}</td>
                    <td className="py-2.5 px-3 text-[#6B555E]">
                      {it.kind === 'return'
                        ? '—'
                        : PAYMENT_LABELS[it.paymentMethod] || it.paymentMethod || '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-[#2D2A26] whitespace-nowrap">
                      {it.kind === 'return' ? `${it.value} un` : formatCurrency(it.value)}
                    </td>
                    <td className="py-2.5 px-3">
                      {it.status ? (
                        <span className="text-[#6B555E]">
                          {STATUS_LABELS[it.status] || it.status}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {/* Paginação */}
      {!isLoading && totalPages > 1 && (
        <div className="flex items-center justify-between">
          <Button
            variant="outline"
            size="sm"
            disabled={safePage <= 1}
            onClick={() => setPage(safePage - 1)}
            className="border-[#E5DFD5] text-[#2D2A26]"
          >
            <ChevronLeft className="h-4 w-4" /> Anterior
          </Button>
          <span className="text-xs text-[#6B555E]">
            Página {safePage} de {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={safePage >= totalPages}
            onClick={() => setPage(safePage + 1)}
            className="border-[#E5DFD5] text-[#2D2A26]"
          >
            Próxima <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      )}

      {/* Modal de itens devolvidos — padrão visual do modal de venda do Financeiro da revendedora */}
      <Dialog open={!!viewReturn} onOpenChange={(open) => !open && setViewReturn(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="font-serif text-base font-bold text-[#2D2A26] flex items-center gap-2">
              <Package className="h-4 w-4 text-[#7A5C2E]" />
              Devolução {viewReturn?.code} — Itens Devolvidos
            </DialogTitle>
          </DialogHeader>
          {viewReturn && (
            <div className="space-y-3">
              <div className="text-xs text-[#6B555E] flex flex-wrap gap-x-4 gap-y-1">
                <span>
                  <strong className="text-[#2D2A26]">Data:</strong>{' '}
                  {formatDateTime(viewReturn.created)}
                </span>
                <span>
                  <strong className="text-[#2D2A26]">Revendedora:</strong>{' '}
                  {viewReturn?.expand?.reseller?.name || '—'}
                </span>
                <span>
                  <strong className="text-[#2D2A26]">Qtde devolvida:</strong>{' '}
                  {viewReturn.total_returned_qty} un
                </span>
              </div>
              {(viewReturn.items || []).length === 0 ? (
                <p className="py-4 text-center text-xs text-[#8C8275]">
                  Sem detalhes de itens registrados nesta devolução.
                </p>
              ) : (
                <div className="border border-[#E5DFD5] rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#FDFBF7] text-[#6B555E] uppercase font-semibold border-b border-[#E5DFD5]">
                      <tr>
                        <th className="py-2 px-2.5">Produto</th>
                        <th className="py-2 px-2.5 text-center">Qtd</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E5DFD5]">
                      {(viewReturn.items || []).map((it: ResellerReturnItem, idxIt: number) => (
                        <ReturnItemRow key={`${it.product_id || 'sem-id'}-${idxIt}`} item={it} />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

function ReturnItemRow({ item }: { item: ResellerReturnItem }) {
  const [photoUrl, setPhotoUrl] = useState('')

  useEffect(() => {
    let active = true
    if (!item.product_id) return
    pb.collection('products')
      .getOne<any>(item.product_id)
      .then((p: any) => {
        if (active) setPhotoUrl(getProductDisplayPhoto(p))
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [item.product_id])

  return (
    <tr>
      <td className="py-2 px-2.5">
        <div className="flex items-center gap-2.5">
          {photoUrl ? (
            <img
              src={photoUrl}
              alt={item.description || 'Produto'}
              className="h-9 w-9 rounded-md object-cover border border-[#E5DFD5]"
              width={36}
              height={36}
            />
          ) : (
            <div className="h-9 w-9 rounded-md bg-[#F3EAD8] border border-[#E5DFD5] flex items-center justify-center text-[#C6A664]">
              <Package className="h-4 w-4" />
            </div>
          )}
          <div className="min-w-0">
            <strong className="font-mono text-[#7A5C2E] block">{item.code || '—'}</strong>
            <span className="text-[#2D2A26] block truncate">
              {item.description || 'Produto sem descrição'}
            </span>
            {item.variacao ? (
              <span className="text-[10px] text-[#8C8275]">{item.variacao}</span>
            ) : null}
          </div>
        </div>
      </td>
      <td className="py-2 px-2.5 text-center font-bold">{item.returned_qty ?? 0}</td>
    </tr>
  )
}
