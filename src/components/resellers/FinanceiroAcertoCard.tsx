import { useMemo, useState } from 'react'
import { Lock, Loader2, Plus, Trash2, Wallet, CheckCircle2, Receipt } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { formatCurrency } from '@/lib/formatters'
import type { DevolutionFinanceSummary } from '@/lib/resellerDevolution'

export type PaymentMethod = 'debit_card' | 'credit_card' | 'cash' | 'pix'

export interface PaymentEntry {
  method: PaymentMethod
  amount: number
  paid_at?: string
}

const COMMISSION_OPTIONS = [30, 35, 40, 45, 50, 55, 60]

const METHOD_LABELS: Record<PaymentMethod, string> = {
  debit_card: 'Débito',
  credit_card: 'Crédito',
  cash: 'Dinheiro',
  pix: 'Pix',
}

interface FinanceiroAcertoProps {
  locked: boolean
  lockedBagQty: number
  resellerName: string
  finance: DevolutionFinanceSummary
  commissionPct: number
  onCommissionChange: (pct: number) => void
  onFinalize: (payments: PaymentEntry[]) => Promise<void>
  isFinalizing: boolean
}

/** Seção financeira do acerto: bloqueada até a maleta esvaziar. */
export function FinanceiroAcertoCard({
  locked,
  lockedBagQty,
  resellerName,
  finance,
  commissionPct,
  onCommissionChange,
  onFinalize,
  isFinalizing,
}: FinanceiroAcertoProps) {
  const [payments, setPayments] = useState<PaymentEntry[]>([])
  const [payModalOpen, setPayModalOpen] = useState(false)
  const [payMethod, setPayMethod] = useState<PaymentMethod>('pix')
  const [payAmount, setPayAmount] = useState('')
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10))

  const paidTotal = useMemo(
    () => Math.round(payments.reduce((acc, p) => acc + p.amount, 0) * 100) / 100,
    [payments],
  )
  const pendingValue = useMemo(
    () => Math.max(0, Math.round((finance.dueValue - paidTotal) * 100) / 100),
    [finance.dueValue, paidTotal],
  )

  const handleAddPayment = () => {
    const amount = Math.round((parseFloat(payAmount.replace(',', '.')) || 0) * 100) / 100
    if (amount <= 0) {
      toast.error('Informe um valor de pagamento maior que zero.')
      return
    }
    if (amount > pendingValue + 0.009) {
      toast.error(
        `O pagamento não pode passar do pendente (${formatCurrency(pendingValue)}). Use parcelas.`,
      )
      return
    }
    setPayments((prev) => [...prev, { method: payMethod, amount, paid_at: payDate }])
    setPayAmount('')
    toast.success(
      `Pagamento de ${formatCurrency(amount)} (${METHOD_LABELS[payMethod]}) registrado nesta sessão.`,
    )
  }

  const handleFinalize = async () => {
    await onFinalize(payments)
    setPayments([])
    setPayModalOpen(false)
  }

  // Quadro resumo COMPARTILHADO: fica legível (somente-leitura) também no
  // estado travado — v0.0.423, em vez de esconder os números atrás do cadeado.
  const summaryGrid = (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
      <div className="p-2.5 rounded-lg bg-[#FDFBF7] border border-[#E5DFD5]">
        <span className="text-[#6B655E] block">Total da maleta</span>
        <p className="font-bold text-[#2D2A26] text-sm">{formatCurrency(finance.bagTotalValue)}</p>
      </div>
      <div className="p-2.5 rounded-lg bg-[#FDFBF7] border border-[#E5DFD5]">
        <span className="text-[#6B655E] block">Devolvido</span>
        <p className="font-bold text-emerald-700 text-sm">
          {finance.returnedQty} peça(s) · {formatCurrency(finance.returnedValue)}
        </p>
      </div>
      <div className="p-2.5 rounded-lg bg-[#FDFBF7] border border-[#E5DFD5]">
        <span className="text-[#6B655E] block">Vendido (a pagar)</span>
        <p className="font-bold text-[#2D2A26] text-sm">{formatCurrency(finance.soldDueValue)}</p>
      </div>
      <div className="p-2.5 rounded-lg bg-[#FDFBF7] border border-[#E5DFD5]">
        <span className="text-[#6B655E] block">Extraviado cobrado</span>
        <p className="font-bold text-red-700 text-sm">{formatCurrency(finance.lostChargedValue)}</p>
      </div>
      <div className="p-2.5 rounded-lg bg-[#FDFBF7] border border-[#E5DFD5]">
        <span className="text-[#6B655E] block">Extraviado não cobrado</span>
        <p className="font-bold text-[#8C8275] text-sm">
          {finance.lostNotChargedQty} peça(s) · R$ 0,00
        </p>
      </div>
      <div className="p-2.5 rounded-lg bg-[#F3EAD8]/60 border border-[#C6A664]/60">
        <span className="text-[#7A5C2E] font-semibold block">Valor pendente</span>
        <p className="font-bold text-[#7A5C2E] text-sm">{formatCurrency(pendingValue)}</p>
      </div>
    </div>
  )

  // Seletor de comissão: o ÚNICO controle que permanece clicável no estado
  // travado (v0.0.423) — a comissão pode ser ajustada antes de liberar.
  const commissionSelect = (
    <div className="flex items-center gap-2">
      <Label htmlFor="comissao-acerto" className="text-xs font-semibold text-[#7A5C2E]">
        Comissão:
      </Label>
      <select
        id="comissao-acerto"
        value={commissionPct}
        onChange={(e) => onCommissionChange(Number(e.target.value))}
        className="flex h-8 rounded-md border border-[#E5DFD5] bg-white px-2 py-1 text-xs font-bold text-[#2D2A26] shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#C6A664]"
      >
        {COMMISSION_OPTIONS.map((pct) => (
          <option key={pct} value={pct}>
            {pct}%
          </option>
        ))}
      </select>
    </div>
  )

  if (locked) {
    return (
      <Card className="border-[#E5DFD5] bg-[#F5F3EE]">
        <CardHeader className="pb-3 border-b border-[#E5DFD5] bg-[#FDFBF7]">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="font-serif text-sm font-bold text-[#2D2A26] flex items-center gap-2">
                <Lock className="h-4 w-4 text-[#8C8275]" aria-hidden="true" />
                Financeiro do acerto
              </h3>
              <span className="text-[10px] font-bold text-[#8C8275] bg-[#E5DFD5] px-2 py-0.5 rounded">
                Bloqueado
              </span>
            </div>
            {commissionSelect}
          </div>
        </CardHeader>
        <CardContent className="p-4 space-y-4">
          {summaryGrid}
          <p className="text-xs text-[#6B655E] flex items-start gap-2">
            <Lock className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[#8C8275]" aria-hidden="true" />
            Destine todas as {lockedBagQty} peça(s) da maleta (devolver, vendidas ou extraviado)
            para liberar o financeiro.
          </p>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card className="border-[#C6A664] bg-white">
      <CardHeader className="pb-3 border-b border-[#E5DFD5] bg-[#FDFBF7]">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h3 className="font-serif text-sm font-bold text-[#2D2A26] flex items-center gap-2">
            <Wallet className="h-4 w-4 text-[#7A5C2E]" aria-hidden="true" />
            Financeiro do acerto — {resellerName}
          </h3>
          {commissionSelect}
        </div>
      </CardHeader>

      <CardContent className="p-4 space-y-4">
        {/* Quadro resumo */}
        {summaryGrid}

        {/* Ações */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setPayModalOpen(true)}
            className="border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] text-xs flex items-center gap-1.5"
          >
            <Plus className="h-3.5 w-3.5" />
            Registrar pagamento
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={handleFinalize}
            disabled={isFinalizing}
            className="bg-[#7A5C2E] hover:bg-[#634923] text-white text-xs flex items-center gap-1.5"
          >
            {isFinalizing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" />
            )}
            {isFinalizing ? 'Finalizando acerto...' : 'Finalizar acerto'}
          </Button>
        </div>

        {/* Pagamentos da sessão */}
        <div>
          <p className="text-[11px] font-semibold text-[#7A5C2E] mb-1">
            Pagamentos desta sessão ({payments.length}) · total {formatCurrency(paidTotal)}
          </p>
          {payments.length === 0 ? (
            <p className="text-[11px] text-[#8C8275]">
              Nenhum pagamento registrado. O valor pendente final fica registrado como pendência de
              pagamento.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {payments.map((p, idx) => (
                <li
                  key={`${p.method}-${idx}`}
                  className="flex items-center justify-between gap-2 text-[11px] bg-[#FDFBF7] border border-[#E5DFD5] rounded-lg px-2.5 py-1.5"
                >
                  <span className="flex items-center gap-1.5 text-[#2D2A26] font-semibold">
                    <Receipt className="h-3.5 w-3.5 text-[#C6A664]" aria-hidden="true" />
                    {METHOD_LABELS[p.method]}
                    {p.paid_at ? ` · ${p.paid_at.split('-').reverse().join('/')}` : ''}
                  </span>
                  <span className="flex items-center gap-2">
                    <strong className="text-[#7A5C2E]">{formatCurrency(p.amount)}</strong>
                    <button
                      type="button"
                      onClick={() => setPayments((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-[#B3261E] hover:bg-[#B3261E]/10 p-1 rounded"
                      aria-label={`Remover pagamento ${idx + 1}`}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Modal registrar pagamento */}
        <Dialog open={payModalOpen} onOpenChange={setPayModalOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="font-serif text-[#2D2A26]">Registrar pagamento</DialogTitle>
              <DialogDescription className="text-xs text-[#6B655E]">
                Parcelado é permitido: registre um pagamento por parcela. Pendente atual:{' '}
                {formatCurrency(pendingValue)}.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="pag-meio" className="text-xs text-[#6B655E]">
                    Meio de pagamento
                  </Label>
                  <select
                    id="pag-meio"
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                    className="flex h-9 w-full rounded-md border border-[#E5DFD5] bg-white px-3 py-1 text-xs shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#C6A664]"
                  >
                    {(Object.keys(METHOD_LABELS) as PaymentMethod[]).map((method) => (
                      <option key={method} value={method}>
                        {METHOD_LABELS[method]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pag-valor" className="text-xs text-[#6B655E]">
                    Valor (R$)
                  </Label>
                  <Input
                    id="pag-valor"
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    className="text-xs"
                    placeholder="0,00"
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="pag-data" className="text-xs text-[#6B655E]">
                  Data
                </Label>
                <Input
                  id="pag-data"
                  type="date"
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                  className="text-xs"
                />
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleAddPayment}
                className="w-full border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] text-xs"
              >
                <Plus className="h-3.5 w-3.5 mr-1" />
                Adicionar pagamento
              </Button>
              {payments.length > 0 && (
                <ul className="space-y-1">
                  {payments.map((p, idx) => (
                    <li
                      key={`${p.method}-modal-${idx}`}
                      className="flex items-center justify-between text-[11px] text-[#2D2A26]"
                    >
                      <span>
                        {METHOD_LABELS[p.method]} · {p.paid_at?.split('-').reverse().join('/')}
                      </span>
                      <span className="flex items-center gap-2">
                        <strong>{formatCurrency(p.amount)}</strong>
                        <button
                          type="button"
                          onClick={() => setPayments((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-[#B3261E] hover:bg-[#B3261E]/10 p-1 rounded"
                          aria-label={`Remover pagamento ${idx + 1}`}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPayModalOpen(false)}
                className="text-xs"
              >
                Fechar
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleFinalize}
                disabled={isFinalizing}
                className="bg-[#7A5C2E] hover:bg-[#634923] text-white text-xs"
              >
                {isFinalizing ? 'Finalizando...' : 'Confirmar e finalizar acerto'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  )
}

export default FinanceiroAcertoCard
