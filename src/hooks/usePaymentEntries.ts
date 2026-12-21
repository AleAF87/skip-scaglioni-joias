import { useMemo, useState } from 'react'
import { formatCurrency } from '@/lib/formatters'

export type PosPaymentMethod = 'pix' | 'cash' | 'credit_card' | 'debit_card'

export interface PaymentEntry {
  method: PosPaymentMethod
  amount: number
  notes?: string
}

export const PAYMENT_METHOD_LABELS: Record<PosPaymentMethod, string> = {
  pix: 'Pix',
  cash: 'Dinheiro',
  credit_card: 'Cartão Crédito',
  debit_card: 'Cartão Débito',
}

export const round2 = (v: number) => Math.round((v || 0) * 100) / 100

const METHOD_ALIASES: Record<string, PosPaymentMethod> = {
  pix: 'pix',
  cash: 'cash',
  dinheiro: 'cash',
  credit_card: 'credit_card',
  creditcard: 'credit_card',
  cartao_credito: 'credit_card',
  debit_card: 'debit_card',
  debitcard: 'debit_card',
  cartao_debito: 'debit_card',
}

export function normalizePaymentMethod(value: unknown): PosPaymentMethod {
  const key = String(value || '')
    .toLowerCase()
    .trim()
  return METHOD_ALIASES[key] || 'pix'
}

/**
 * Parse tolerante do valor digitado: aceita "100", "100,50" e "1.000,00".
 * (pt-BR: vírgula = decimal; se houver vírgula, pontos são milhar.)
 */
export function parseAmountInput(raw: string): number {
  const trimmed = (raw || '').trim()
  if (!trimmed) return 0
  let normalized = trimmed
  if (trimmed.includes(',')) {
    normalized = trimmed.replace(/\./g, '').replace(',', '.')
  } else if ((trimmed.match(/\./g) || []).length > 1) {
    normalized = trimmed.replace(/\./g, '')
  }
  const value = parseFloat(normalized)
  return isNaN(value) ? 0 : Math.max(0, round2(value))
}

export function formatPaymentEntry(entry: PaymentEntry): string {
  return `${PAYMENT_METHOD_LABELS[entry.method]}: ${formatCurrency(round2(entry.amount))}`
}

/**
 * Estado de pagamentos múltiplos do PDV (Lote B): lista de lançamentos
 * (forma + valor), total pago, saldo devedor e ações (adicionar/remover/limpar).
 * O backend (sales_checkout.js / reseller_stock_operations.js, v0.0.393) recebe
 * `payments: [{ method, amount, notes }]` e calcula paid/pending no servidor.
 */
export function usePaymentEntries(total: number) {
  const [payments, setPayments] = useState<PaymentEntry[]>([])
  const [entryMethod, setEntryMethod] = useState<PosPaymentMethod>('pix')
  const [entryAmount, setEntryAmount] = useState<string>('')

  const paid = useMemo(() => round2(payments.reduce((acc, p) => acc + p.amount, 0)), [payments])
  const balance = useMemo(() => round2(total - paid), [total, paid])
  const hasEntries = payments.length > 0

  const addEntry = (rawAmount?: string): boolean => {
    const source = rawAmount !== undefined ? rawAmount : entryAmount
    const amount = parseAmountInput(source)
    if (amount <= 0) return false
    const capped = Math.min(amount, Math.max(0, balance))
    if (capped <= 0) return false
    setPayments((prev) => [...prev, { method: entryMethod, amount: capped, notes: '' }])
    setEntryAmount('')
    return true
  }

  const removeEntry = (index: number) => {
    setPayments((prev) => prev.filter((_, i) => i !== index))
  }

  const clear = () => {
    setPayments([])
    setEntryAmount('')
  }

  /** Valor restante para fechar exatamente o total (0 se já pagou ou passou). */
  const remaining = Math.max(0, balance)

  return {
    payments,
    entryMethod,
    setEntryMethod,
    entryAmount,
    setEntryAmount,
    paid,
    balance,
    remaining,
    hasEntries,
    addEntry,
    removeEntry,
    clear,
  }
}
