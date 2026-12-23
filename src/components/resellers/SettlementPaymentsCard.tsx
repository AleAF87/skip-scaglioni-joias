/**
 * v0.0.413 — Card de pagamentos do acerto na tela "Ver acerto": lista o
 * histórico (reseller_settlement_payments) e permite registrar novas parcelas
 * (parciais, múltiplos meios) via rota settlement-payment do backend, que
 * atualiza total_paid/balance_due do acerto. Ao zerar o saldo, o acerto fica
 * QUITADO.
 */
import { useState } from 'react'
import { Loader2, Lock, Plus, Receipt, Wallet } from 'lucide-react'
import { toast } from 'sonner'

import pb from '@/lib/pocketbase/client'
import { getBackendErrorMessage } from '@/lib/backendErrors'
import { formatCurrency } from '@/lib/formatters'
import type { ResellerSettlementPayment } from '@/types'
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

export type SettlementPaymentMethod = 'pix' | 'cash' | 'credit_card' | 'debit_card'

const METHOD_LABELS: Record<SettlementPaymentMethod, string> = {
  pix: 'Pix',
  cash: 'Dinheiro',
  credit_card: 'Crédito',
  debit_card: 'Débito',
}

function formatDateBr(iso?: string): string {
  if (!iso) return '—'
  const date = iso.slice(0, 10).split('-').reverse().join('/')
  return date
}

interface Props {
  returnId: string
  payments: ResellerSettlementPayment[]
  balanceDue: number
  settled: boolean
  canManage: boolean
  onUpdated: (totalPaid: number, balanceDue: number, financialStatus: string) => void
}

export function ResellerSettlementPaymentsCard({
  returnId,
  payments,
  balanceDue,
  settled,
  canManage,
  onUpdated,
}: Props) {
  const [modalOpen, setModalOpen] = useState(false)
  const [method, setMethod] = useState<SettlementPaymentMethod>('pix')
  const [amount, setAmount] = useState('')
  const [paidAt, setPaidAt] = useState(() => new Date().toISOString().slice(0, 10))
  const [isSaving, setIsSaving] = useState(false)

  const totalPaidHistory = payments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0)

  const openModal = () => {
    if (settled || balanceDue <= 0.009) {
      toast.info('Este acerto já está quitado — não há saldo a pagar.')
      return
    }
    setAmount('')
    setModalOpen(true)
  }

  const handleSubmit = async () => {
    const value = Math.round((parseFloat(amount.replace(',', '.')) || 0) * 100) / 100
    if (value <= 0) {
      toast.error('Informe um valor de pagamento maior que zero.')
      return
    }
    if (value > balanceDue + 0.009) {
      toast.error(
        `O pagamento não pode passar do saldo pendente (${formatCurrency(balanceDue)}). Use parcelas.`,
      )
      return
    }
    setIsSaving(true)
    try {
      const res = (await pb.send('/backend/v1/reseller-stock/settlement-payment', {
        method: 'POST',
        body: JSON.stringify({
          return_id: returnId,
          amount: value,
          method,
          paid_at: paidAt ? new Date(`${paidAt}T12:00:00`).toISOString() : undefined,
        }),
      })) as {
        success?: boolean
        total_paid?: number
        balance_due?: number
        financial_status?: string
        error?: string
      }
      if (res?.error) throw new Error(res.error)
      if (typeof res?.total_paid !== 'number') {
        throw new Error('Resposta inesperada do servidor.')
      }
      onUpdated(res.total_paid, res.balance_due, res.financial_status || 'partial')
      setModalOpen(false)
      toast.success(
        `Pagamento de ${formatCurrency(value)} registrado. Saldo restante: ${formatCurrency(
          res.balance_due ?? 0,
        )}.`,
      )
    } catch (err) {
      toast.error(getBackendErrorMessage(err) || 'Falha ao registrar pagamento.')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <Card className="border-[#E5DFD5] bg-white">
      <CardHeader className="pb-3 border-b border-[#E5DFD5] bg-[#FDFBF7]">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="font-serif text-sm font-bold text-[#2D2A26] flex items-center gap-2">
            <Wallet className="h-4 w-4 text-[#7A5C2E]" aria-hidden="true" />
            Pagamentos do acerto
          </h2>
          {canManage && !settled && (
            <Button
              size="sm"
              variant="outline"
              onClick={openModal}
              disabled={balanceDue <= 0.009}
              className="border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] text-xs flex items-center gap-1.5"
            >
              <Plus className="h-3.5 w-3.5" />
              Registrar pagamento
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="p-4 space-y-3">
        {canManage && canManageNote(settled)}
        {payments.length === 0 ? (
          <p className="text-xs text-[#8C8275]">
            Nenhum pagamento registrado para este acerto ainda.
            {balanceDue > 0 ? ` Saldo em aberto: ${formatCurrency(balanceDue)}.` : ''}
          </p>
        ) : (
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold text-[#7A5C2E]">
              Histórico ({payments.length}) · total {formatCurrency(totalPaidHistory)}
            </p>
            <ul className="space-y-1.5">
              {payments.map((p) => (
                <li
                  key={p.id}
                  className="flex items-center justify-between gap-2 text-xs bg-[#FDFBF7] border border-[#E5DFD5] rounded-lg px-3 py-2"
                >
                  <span className="flex items-center gap-2 text-[#2D2A26] font-semibold">
                    <Receipt className="h-3.5 w-3.5 text-[#C6A664]" aria-hidden="true" />
                    {METHOD_LABELS[(p.method as SettlementPaymentMethod) || 'pix'] || p.method}
                    <span className="font-normal text-[#8C8275]">
                      {formatDateBr(p.paid_at || p.created)}
                    </span>
                  </span>
                  <strong className="text-[#7A5C2E]">{formatCurrency(p.amount)}</strong>
                </li>
              ))}
            </ul>
          </div>
        )}
        {settled && (
          <p className="text-[11px] text-emerald-700 font-semibold">
            Acerto QUITADO — todos os pagamentos foram registrados acima.
          </p>
        )}
      </CardContent>

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-serif text-[#2D2A26]">Registrar pagamento</DialogTitle>
            <DialogDescription className="text-xs text-[#6B655E]">
              Parcelado é permitido: registre um pagamento por parcela. Saldo atual:{' '}
              {formatCurrency(balanceDue)}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="pg-acerto-meio" className="text-xs text-[#6B655E]">
                  Meio de pagamento
                </Label>
                <select
                  id="pg-acerto-meio"
                  value={method}
                  onChange={(e) => setMethod(e.target.value as SettlementPaymentMethod)}
                  className="flex h-9 w-full rounded-md border border-[#E5DFD5] bg-white px-3 py-1 text-xs shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#C6A664]"
                >
                  {(Object.keys(METHOD_LABELS) as SettlementPaymentMethod[]).map((m) => (
                    <option key={m} value={m}>
                      {METHOD_LABELS[m]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="pg-acerto-valor" className="text-xs text-[#6B655E]">
                  Valor (R$)
                </Label>
                <Input
                  id="pg-acerto-valor"
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="text-xs"
                  placeholder="0,00"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pg-acerto-data" className="text-xs text-[#6B655E]">
                Data do pagamento
              </Label>
              <Input
                id="pg-acerto-data"
                type="date"
                value={paidAt}
                onChange={(e) => setPaidAt(e.target.value)}
                className="text-xs"
              />
            </div>
            <button
              type="button"
              onClick={() => setAmount(balanceDue.toFixed(2))}
              className="text-[11px] text-[#7A5C2E] underline hover:text-[#634923]"
            >
              Usar saldo total ({formatCurrency(balanceDue)})
            </button>
          </div>
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setModalOpen(false)}
              className="text-xs"
            >
              Cancelar
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleSubmit}
              disabled={isSaving}
              className="bg-[#7A5C2E] hover:bg-[#634923] text-white text-xs flex items-center gap-1.5"
            >
              {isSaving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              {isSaving ? 'Registrando...' : 'Confirmar pagamento'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}

function canManageNote(settled: boolean) {
  return settled ? (
    <span className="text-[11px] text-[#8C8275] flex items-center gap-1.5">
      <Lock className="h-3 w-3" aria-hidden="true" />
      Acerto quitado — pagamentos encerrados.
    </span>
  ) : null
}

export default ResellerSettlementPaymentsCard
