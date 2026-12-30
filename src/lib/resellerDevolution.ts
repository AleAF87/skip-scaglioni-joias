import { Product, ResellerDelivery, ResellerReturn, ResellerSale, ResellerStockItem } from '@/types'
import { getProductDisplayPhoto } from '@/lib/formatters'
import { getProductFullName } from '@/types/labelContent'
import type { DevolutionBucket, DevolutionRow } from '@/components/resellers/DevolucaoTables'

/**
 * Regras da Devolução de revendedora (Parte 1): preço da maleta de origem,
 * construção das linhas das 4 tabelas, remanejamento, cálculo financeiro e
 * montagem do payload de fechamento (processReturn).
 *
 * REGRA DE PREÇO: o preço da peça é o selling_price gravado no JSON de itens da
 * MALETA (reseller_deliveries) que entregou a peça e AINDA ESTÁ EM POSSE — a
 * mais ANTIGA; nunca de maleta devolvida nem o preço atual do produto.
 */

export type DevolutionRows = Record<DevolutionBucket, DevolutionRow[]>

export const devolutionRowKey = (productId: string, variationId?: string | null): string =>
  `${productId}::${variationId || ''}`

const rowPhoto = (product?: Product | null): string | null =>
  product ? getProductDisplayPhoto(product) : null

const rowDescription = (product?: Product | null, fallback?: string): string =>
  (product && getProductFullName(product)) ||
  product?.description ||
  product?.nome_produto ||
  fallback ||
  'Joia'

/** Mapa preço-da-maleta: maletas aceitas e AINDA NÃO devolvidas, da mais antiga. */
export function buildBagPriceMap(
  deliveries: ResellerDelivery[],
  returns: ResellerReturn[],
): Map<string, number> {
  const returnedRefs = new Set(returns.map((item) => item.delivery_ref).filter(Boolean) as string[])
  const openDeliveries = deliveries
    .filter((delivery) => delivery.status === 'accepted' && !returnedRefs.has(delivery.id))
    .sort((a, b) => String(a.created).localeCompare(String(b.created)))

  const map = new Map<string, number>()
  for (const delivery of openDeliveries) {
    for (const item of delivery.items || []) {
      if (!item.product_id || !(item.selling_price > 0)) continue
      const withVariation = devolutionRowKey(item.product_id, item.variation_id)
      if (!map.has(withVariation)) map.set(withVariation, item.selling_price)
      const plain = devolutionRowKey(item.product_id)
      if (!map.has(plain)) map.set(plain, item.selling_price)
    }
  }
  return map
}

/**
 * Mapa paralelo peça → números das maletas de origem (v0.0.423): as maletas
 * aceitas e AINDA EM POSSE que entregaram cada peça (mesma regra do
 * buildBagPriceMap — nunca maleta devolvida). Chave = devolutionRowKey.
 */
export function buildBagOriginMap(
  deliveries: ResellerDelivery[],
  returns: ResellerReturn[],
): Map<string, string[]> {
  const returnedRefs = new Set(returns.map((item) => item.delivery_ref).filter(Boolean) as string[])
  const openDeliveries = deliveries
    .filter((delivery) => delivery.status === 'accepted' && !returnedRefs.has(delivery.id))
    .sort((a, b) => String(a.created).localeCompare(String(b.created)))

  const map = new Map<string, string[]>()
  for (const delivery of openDeliveries) {
    const bagNumber = String(delivery.code || '').trim()
    if (!bagNumber) continue
    for (const item of delivery.items || []) {
      if (!item.product_id) continue
      const withVariation = devolutionRowKey(item.product_id, item.variation_id)
      if (!map.has(withVariation)) map.set(withVariation, [bagNumber])
      else {
        const list = map.get(withVariation)!
        if (!list.includes(bagNumber)) list.push(bagNumber)
      }
      const plain = devolutionRowKey(item.product_id)
      if (!map.has(plain)) map.set(plain, [bagNumber])
      else {
        const list = map.get(plain)!
        if (!list.includes(bagNumber)) list.push(bagNumber)
      }
    }
  }
  return map
}

/**
 * Números ÚNICOS das maletas cobertas por um conjunto de linhas (v0.0.423):
 * maletas de origem das peças nas linhas, na ordem em que foram entregues.
 */
export function coveredBagsLabel(
  originMap: Map<string, string[]>,
  rows: Array<{ productId: string; variationId?: string | null }>,
): string {
  const bags: string[] = []
  for (const row of rows) {
    for (const bag of originMap.get(devolutionRowKey(row.productId, row.variationId)) || []) {
      if (!bags.includes(bag)) bags.push(bag)
    }
    for (const bag of originMap.get(devolutionRowKey(row.productId)) || []) {
      if (!bags.includes(bag)) bags.push(bag)
    }
  }
  return bags.join(', ')
}

/** Preço da peça: maleta de origem (mais antiga em posse) → posse → produto. */
export function bagPriceOf(
  priceMap: Map<string, number>,
  productId: string,
  variationId?: string | null,
  stockItem?: ResellerStockItem | null,
  product?: Product | null,
): number {
  return (
    priceMap.get(devolutionRowKey(productId, variationId)) ??
    priceMap.get(devolutionRowKey(productId)) ??
    stockItem?.selling_price ??
    product?.selling_price ??
    0
  )
}

/** Linhas da MALETA: tudo que está em posse (nunca inclui vendas do PDV). */
export function rowsFromStock(
  stockItems: ResellerStockItem[],
  priceMap: Map<string, number>,
): DevolutionRow[] {
  return stockItems
    .filter((item) => item.quantity > 0)
    .map((item) => {
      const product = item.expand?.product
      return {
        key: devolutionRowKey(item.product),
        productId: item.product,
        code: product?.code || '',
        description: rowDescription(product),
        variacao: product?.variacao,
        barcode: product?.codigo_barras,
        photo: rowPhoto(product),
        price: bagPriceOf(priceMap, item.product, undefined, item, product),
        qty: item.quantity,
        origin: 'posse' as const,
        saleIds: [],
      }
    })
}

/** Linhas VENDIDAS: vendas concluídas no PDV ainda não acertadas. */
export function rowsFromSales(
  sales: ResellerSale[],
  productsById: Record<string, Product>,
  priceMap: Map<string, number>,
): DevolutionRow[] {
  const byKey = new Map<string, DevolutionRow>()
  for (const sale of sales) {
    for (const item of sale.items || []) {
      const key = devolutionRowKey(item.product_id, item.variation_id)
      const product = productsById[item.product_id]
      const price =
        bagPriceOf(priceMap, item.product_id, item.variation_id, null, product) || item.unit_price
      const existing = byKey.get(key)
      if (existing) {
        existing.qty += item.quantity
        if (!existing.saleIds.includes(sale.id)) existing.saleIds.push(sale.id)
        if (!existing.price) existing.price = price
      } else {
        byKey.set(key, {
          key,
          productId: item.product_id,
          code: item.code || product?.code || '',
          description: rowDescription(product, item.description),
          variacao: item.variation_sku || product?.variacao,
          variationId: item.variation_id,
          barcode: product?.codigo_barras,
          photo: rowPhoto(product),
          price,
          qty: item.quantity,
          origin: 'pdv',
          saleIds: [sale.id],
        })
      }
    }
  }
  return Array.from(byKey.values())
}

function mergeRowInto(
  list: DevolutionRow[],
  row: DevolutionRow,
  bucket: DevolutionBucket,
): DevolutionRow[] {
  const existing = list.find((item) => item.key === row.key)
  if (!existing) {
    return [
      ...list,
      {
        ...row,
        charged: bucket === 'extraviado' ? (row.charged ?? true) : undefined,
      },
    ]
  }
  return list.map((item) =>
    item.key === row.key
      ? {
          ...item,
          qty: item.qty + row.qty,
          saleIds: Array.from(new Set([...item.saleIds, ...row.saleIds])),
          charged: bucket === 'extraviado' ? (item.charged ?? row.charged ?? true) : undefined,
        }
      : item,
  )
}

/** Remanejamento: move a linha inteira entre as tabelas (correção de erro). */
export function moveDevolutionRows(
  rows: DevolutionRows,
  from: DevolutionBucket,
  key: string,
  to: DevolutionBucket,
): DevolutionRows {
  if (from === to) return rows
  const source = rows[from]
  const index = source.findIndex((item) => item.key === key)
  if (index === -1) return rows
  const row = source[index]
  const rest = [...source.slice(0, index), ...source.slice(index + 1)]
  return { ...rows, [from]: rest, [to]: mergeRowInto(rows[to], row, to) }
}

/** Alterna cobrar / não cobrar de um item da tabela Extraviado. */
export function toggleDevolutionCharge(rows: DevolutionRows, key: string): DevolutionRows {
  return {
    ...rows,
    extraviado: rows.extraviado.map((item) =>
      item.key === key ? { ...item, charged: !(item.charged ?? true) } : item,
    ),
  }
}

export interface DevolutionFinanceSummary {
  bagTotalValue: number
  bagTotalQty: number
  returnedQty: number
  returnedValue: number
  soldFullValueOfSales: number
  soldDueValue: number
  soldQty: number
  lostChargedValue: number
  lostChargedQty: number
  lostNotChargedQty: number
  pendingValue: number
  dueValue: number
}

/**
 * Financeiro (NOVA REGRA — revoga a v0.0.379): vendidas E pendências cobradas
 * (extraviada cobrada ou venda avulsa sem PDV) = preço da maleta × (1 −
 * comissão), como se tivesse vendido; o prejuízo da revendedora é só perder a
 * comissão. NUNCA mais valor integral. Devolvidas e extraviadas não cobradas =
 * R$ 0. O "Valor pendente de devolução" inicia com a soma dos preços das peças
 * em aberto e diminui SOMENTE quando a peça é devolvida ou marcada
 * extraviado-não-cobrado; vendido e extraviado-cobrado NÃO alteram.
 */
export function computeDevolutionFinance(
  rows: DevolutionRows,
  commissionPct: number,
  initialBag: { value: number; qty: number },
): DevolutionFinanceSummary {
  const lineTotal = (list: DevolutionRow[]) =>
    list.reduce((acc, item) => acc + item.price * item.qty, 0)
  const lineQty = (list: DevolutionRow[]) => list.reduce((acc, item) => acc + item.qty, 0)
  const round2 = (value: number) => Math.round(value * 100) / 100

  const soldFullValue = lineTotal(rows.vendidas)
  const soldDueValue = round2(soldFullValue * (1 - commissionPct / 100))
  // Pendência cobrada segue a MESMA regra da venda (NOVA REGRA — revoga a
  // v0.0.379): preço da maleta × (1 − comissão), nunca mais valor integral.
  const chargedLost = rows.extraviado.filter((item) => item.charged !== false)
  const lostChargedValue = round2(lineTotal(chargedLost) * (1 - commissionPct / 100))
  const returnedPosseValue = lineTotal(rows.devolvidos.filter((r) => r.origin === 'posse'))
  const lostNotChargedPosseValue = lineTotal(
    rows.extraviado.filter((item) => item.charged === false && item.origin === 'posse'),
  )
  const pendingValue = Math.max(
    0,
    round2(initialBag.value - returnedPosseValue - lostNotChargedPosseValue),
  )

  return {
    bagTotalValue: round2(initialBag.value),
    bagTotalQty: initialBag.qty,
    returnedQty: lineQty(rows.devolvidos),
    returnedValue: returnedPosseValue,
    soldFullValueOfSales: round2(soldFullValue),
    soldDueValue,
    soldQty: lineQty(rows.vendidas),
    lostChargedValue,
    lostChargedQty: lineQty(chargedLost),
    lostNotChargedQty: lineQty(rows.extraviado.filter((item) => item.charged === false)),
    pendingValue,
    dueValue: round2(soldDueValue + lostChargedValue),
  }
}

/** Vendas 100% dentro da tabela Vendidas — vão para o fechamento via sale_ids. */
export function computeIntactSaleIds(
  vendidasRows: DevolutionRow[],
  sales: ResellerSale[],
): string[] {
  return sales
    .filter(
      (sale) =>
        (sale.items || []).length > 0 &&
        (sale.items || []).every((item) => {
          const row = vendidasRows.find(
            (candidate) => candidate.key === devolutionRowKey(item.product_id, item.variation_id),
          )
          return !!row && row.saleIds.includes(sale.id)
        }),
    )
    .map((sale) => sale.id)
}

export interface DevolutionReturnItemPayload {
  product_id: string
  variation_id?: string
  variation_sku?: string
  variacao?: string
  codigo_barras?: string
  returned_qty: number
  pending_qty: number
  pending_reason?: 'extraviada' | 'venda_avulsa_sem_pdv' | 'outros'
  pending_charge?: boolean
}

/**
 * Payload do fechamento (processReturn): devolvidos → returned_qty;
 * extraviados → pending_qty + cobrança; vendidas que não estiverem intactas
 * nas vendas do PDV → pending "venda_avulsa_sem_pdv" (cobrada).
 */
export function buildReturnItemsPayload(
  rows: DevolutionRows,
  intactSaleIds: string[],
): DevolutionReturnItemPayload[] {
  const map = new Map<string, DevolutionReturnItemPayload>()
  const entryFor = (row: DevolutionRow): DevolutionReturnItemPayload => {
    const key = devolutionRowKey(row.productId, row.variationId)
    let entry = map.get(key)
    if (!entry) {
      entry = {
        product_id: row.productId,
        variation_id: row.variationId,
        variation_sku: row.variacao,
        variacao: row.variacao,
        codigo_barras: row.barcode,
        returned_qty: 0,
        pending_qty: 0,
      }
      map.set(key, entry)
    }
    return entry
  }

  for (const row of rows.devolvidos) {
    entryFor(row).returned_qty += row.qty
  }
  for (const row of rows.extraviado) {
    const entry = entryFor(row)
    entry.pending_qty += row.qty
    entry.pending_reason = 'extraviada'
    entry.pending_charge = row.charged !== false
  }
  for (const row of rows.vendidas) {
    const fullyIntact =
      row.origin === 'pdv' &&
      row.saleIds.length > 0 &&
      row.saleIds.every((id) => intactSaleIds.includes(id))
    if (fullyIntact) continue
    const entry = entryFor(row)
    entry.pending_qty += row.qty
    entry.pending_reason = 'venda_avulsa_sem_pdv'
    entry.pending_charge = true
  }
  return Array.from(map.values())
}
