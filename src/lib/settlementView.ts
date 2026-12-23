/**
 * Helpers da tela "Ver acerto" (v0.0.413): agrupa as posições salvas em
 * `reseller_returns.items` por destino (Devolver → devolvidas; extraviada com
 * `pending_charge` → extraviadas cobradas; sem cobrança → extraviadas não
 * cobradas; vendidas são as vendas do PDV vinculadas via `settlement_return`).
 * Funções PURAS (sem chamada de rede) para poderem ser testadas isoladamente.
 */
import type {
  Product,
  ResellerReturn,
  ResellerReturnItem,
  ResellerSale,
  ResellerSettlementPayment,
  ResellerStockItem,
} from '@/types'

export interface SettlementPositionRow {
  product_id: string
  code: string
  description: string
  variacao?: string | null
  variation_sku?: string | null
  qty: number
  unit_price: number
  value: number
  photo: string | null
}

export interface SettlementGroups {
  devolvidas: SettlementPositionRow[]
  vendidas: SettlementPositionRow[]
  extraviadasCobradas: SettlementPositionRow[]
  extraviadasNaoCobradas: SettlementPositionRow[]
}

export const EMPTY_GROUPS: SettlementGroups = {
  devolvidas: [],
  vendidas: [],
  extraviadasCobradas: [],
  extraviadasNaoCobradas: [],
}

const EMPTY: SettlementGroups = EMPTY_GROUPS

export interface SettlementFinancial {
  totalDue: number
  totalPaid: number
  balanceDue: number
  status: 'open' | 'partial' | 'settled'
}

const r2 = (v: number) => Math.round(v * 100) / 100

export function isSettled(financial: SettlementFinancial): boolean {
  return financial.status === 'settled' || financial.balanceDue <= 0.009
}

export function groupReturnPositions(
  items: ResellerReturnItem[] | null | undefined,
): SettlementGroups {
  const raw = Array.isArray(items) ? items : []
  if (raw.length === 0) return { ...EMPTY }
  const groups: SettlementGroups = {
    devolvidas: [],
    vendidas: [],
    extraviadasCobradas: [],
    extraviadasNaoCobradas: [],
  }
  for (const it of raw) {
    if (!it || typeof it !== 'object') continue
    const qtyReturned = Math.max(0, parseInt(String(it.returned_qty ?? 0), 10) || 0)
    const qtyPending = Math.max(0, parseInt(String(it.pending_qty ?? 0), 10) || 0)
    if (qtyReturned === 0 && qtyPending === 0) continue
    const unit = Number(it.selling_price ?? 0) || 0
    const base = {
      product_id: String(it.product_id || ''),
      code: String(it.code || ''),
      description: String(it.description || ''),
      variacao: (it as { variacao?: string | null }).variacao ?? null,
      variation_sku: it.variation_sku ?? null,
      unit_price: unit,
      photo: null,
    }
    if (qtyReturned > 0) {
      groups.devolvidas.push({
        ...base,
        qty: qtyReturned,
        value: r2(unit * qtyReturned),
      })
    }
    if (qtyPending > 0) {
      const reason = String(it.pending_reason || 'extraviada')
      const charged = (it as { pending_charge?: boolean }).pending_charge !== false
      const row: SettlementPositionRow = {
        ...base,
        qty: qtyPending,
        value: charged ? r2(Number(it.scaglioni_due ?? 0) || unit * qtyPending) : 0,
      }
      if (reason === 'venda_avulsa_sem_pdv') {
        groups.vendidas.push(row)
      } else if (reason === 'extraviada') {
        if (charged) groups.extraviadasCobradas.push(row)
        else groups.extraviadasNaoCobradas.push(row)
      } else if (charged) {
        groups.extraviadasCobradas.push(row)
      } else {
        groups.extraviadasNaoCobradas.push(row)
      }
    }
  }
  return groups
}

export function buildVendidasFromSales(sales: ResellerSale[]): SettlementPositionRow[] {
  const rows: SettlementPositionRow[] = []
  for (const sale of sales) {
    for (const it of Array.isArray(sale.items) ? sale.items : []) {
      const qty = Math.max(0, parseInt(String(it.quantity ?? 0), 10) || 0)
      if (qty === 0) continue
      const unit = Number(it.unit_price ?? 0) || 0
      rows.push({
        product_id: String(it.product_id || ''),
        code: String(it.code || ''),
        description: String(it.description || ''),
        variacao: (it as { variacao?: string | null }).variacao ?? null,
        variation_sku: it.variation_sku ?? null,
        qty,
        unit_price: unit,
        value: r2(Number(it.total ?? 0) || unit * qty),
        photo: null,
      })
    }
  }
  return rows
}

export function photoForProductId(
  productId: string,
  productsById: Map<string, Product>,
  stockItemsById: Map<string, ResellerStockItem>,
): string | null {
  const stock = stockItemsById.get(productId)
  if (stock?.expand?.product) return stock.expand.product.image_url || null
  const product = productsById.get(productId)
  if (!product) return null
  if (Array.isArray(product.photos) && product.photos.length > 0 && product.id) {
    // fotos via arquivos do PocketBase são resolvidas no componente (getFileUrl)
    return `pb:products/${product.id}/${product.photos[0]}`
  }
  return product.image_url || null
}

export function sumGroup(rows: SettlementPositionRow[]): { qty: number; value: number } {
  return rows.reduce(
    (acc, r) => ({
      qty: acc.qty + (r.qty || 0),
      value: r2(acc.value + (r.value || 0)),
    }),
    { qty: 0, value: 0 },
  )
}

export function settlementFinancialOf(ret: ResellerReturn | null | undefined): SettlementFinancial {
  return {
    totalDue: r2(ret?.total_financial_due ?? 0),
    totalPaid: r2(ret?.total_paid ?? 0),
    balanceDue: r2(ret?.balance_due ?? 0),
    status: (ret?.financial_status as SettlementFinancial['status']) || 'open',
  }
}

export function paymentHistoryOf(
  payments: ResellerSettlementPayment[] | null | undefined,
): ResellerSettlementPayment[] {
  return (payments || []).slice().sort((a, b) => {
    const da = a.paid_at || a.created
    const db = b.paid_at || b.created
    return da < db ? -1 : da > db ? 1 : 0
  })
}
