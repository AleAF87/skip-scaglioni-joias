import { PositionedDraftItem } from '@/services/deliveryBlocksService'

/**
 * Snapshot de blocos gravado na entrega (campo `blocks_snapshot`), reconstruído
 * a partir dos ITENS posicionados do rascunho (v0.0.387 — modelo lista-rascunho
 * com `block_seq`/`list_order` por item). Retrocompatível com entregas antigas
 * cujo snapshot veio dos registros de blocos.
 */

export const DELIVERY_BLOCKS_SNAPSHOT_FIELD = 'blocks_snapshot'

/** Bloco de peças: seq = número do bloco (1-based), piece_ids = produto × qty. */
export interface DeliveryBlocksSnapshot {
  seq: number
  quantity: number
  piece_ids: string[]
}

/**
 * Constrói o snapshot a partir dos itens posicionados do rascunho: agrupa por
 * `block_seq`, soma quantidades e expande `piece_ids` (productId × qty) na
 * ordem de `list_order` dentro de cada bloco.
 */
export function buildDeliveryBlocksSnapshotFromItems(
  items: PositionedDraftItem[],
): DeliveryBlocksSnapshot[] {
  const bySeq = new Map<number, PositionedDraftItem[]>()
  for (const it of items || []) {
    const seq = Math.max(0, Math.floor(Number(it?.block_seq) || 0))
    if (seq <= 0) continue
    const arr = bySeq.get(seq)
    if (arr) arr.push(it)
    else bySeq.set(seq, [it])
  }
  const seqs = Array.from(bySeq.keys()).sort((a, b) => a - b)
  return seqs.map((seq) => {
    const group = bySeq.get(seq) || []
    group.sort(
      (a, b) => Math.floor(Number(a?.list_order) || 0) - Math.floor(Number(b?.list_order) || 0),
    )
    const piece_ids: string[] = []
    let quantity = 0
    for (const it of group) {
      const qty = Math.max(1, Math.floor(Number(it?.quantity) || 1))
      const pid = String(it?.product_id || '')
      quantity += qty
      for (let i = 0; i < qty; i++) {
        if (pid) piece_ids.push(pid)
      }
    }
    return { seq, quantity, piece_ids }
  })
}

/** Wrapper retrocompatível (entregas antigas): registros de blocos → snapshot. */
export function buildDeliveryBlocksSnapshotFromRecords(
  records: Array<{ seq?: number; piece_ids?: string[]; quantity?: number }>,
): DeliveryBlocksSnapshot[] {
  return (records || [])
    .filter((r) => Math.floor(Number(r?.seq) || 0) > 0)
    .map((r) => ({
      seq: Math.floor(Number(r.seq) || 0),
      quantity: Math.max(
        0,
        Math.floor(Number(r.quantity) || (Array.isArray(r.piece_ids) ? r.piece_ids.length : 0)),
      ),
      piece_ids: Array.isArray(r.piece_ids) ? r.piece_ids.map(String) : [],
    }))
    .sort((a, b) => a.seq - b.seq)
}

/** Lê o snapshot gravado numa entrega (campo JSON `blocks_snapshot`). */
export function getDeliveryBlocksSnapshot(delivery: unknown): DeliveryBlocksSnapshot[] {
  const raw = delivery
    ? (delivery as Record<string, unknown>)[DELIVERY_BLOCKS_SNAPSHOT_FIELD]
    : null
  if (!Array.isArray(raw)) return []
  return raw
    .filter((b): b is Record<string, unknown> => !!b && typeof b === 'object')
    .map((b) => ({
      seq: Math.floor(Number(b.seq) || 0),
      quantity: Math.max(0, Math.floor(Number(b.quantity) || 0)),
      piece_ids: Array.isArray(b.piece_ids) ? b.piece_ids.map(String) : [],
    }))
    .filter((b) => b.seq > 0)
    .sort((a, b) => a.seq - b.seq)
}
