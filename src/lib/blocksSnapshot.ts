import { BlockRecord } from '@/services/deliveryBlocksService'

/**
 * Retrato (snapshot) dos blocos da montagem, gravado NA maleta
 * (reseller_deliveries.blocks_snapshot) quando a entrega é confirmada.
 * É imutável depois disso: serve ao Termo de Recebimento impresso.
 */

export const DELIVERY_BLOCKS_SNAPSHOT_FIELD = 'blocks_snapshot'

export interface DeliveryBlocksSnapshot {
  /** Ordem de criação do bloco (1, 2, 3…). */
  seq: number
  /** IDs dos produtos daquele bloco, na ordem em que foram lidas. */
  piece_ids: string[]
}

/**
 * Monta o retrato a partir dos registros reais dos blocos (coleção
 * delivery_blocks), que guardam a lista de IDs das peças de cada bloco.
 */
export function buildDeliveryBlocksSnapshotFromRecords(
  records: BlockRecord[],
): DeliveryBlocksSnapshot[] {
  return [...records]
    .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0))
    .map((r, idx) => ({
      seq: Number(r.seq) || idx + 1,
      piece_ids: Array.isArray(r.piece_ids) ? r.piece_ids.filter((x): x is string => !!x) : [],
    }))
    .filter((b) => b.piece_ids.length > 0)
}

/** Lê o retrato gravado na maleta (array vazio quando não há / é antiga). */
export function getDeliveryBlocksSnapshot(delivery: unknown): DeliveryBlocksSnapshot[] {
  const raw =
    delivery && typeof delivery === 'object'
      ? (delivery as Record<string, unknown>)[DELIVERY_BLOCKS_SNAPSHOT_FIELD]
      : undefined
  if (!Array.isArray(raw)) return []
  return raw
    .map((entry, idx) => {
      const obj = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
      const pieceIds = Array.isArray(obj.piece_ids)
        ? obj.piece_ids.filter((x): x is string => typeof x === 'string' && x.length > 0)
        : []
      return {
        seq: typeof obj.seq === 'number' ? obj.seq : idx + 1,
        piece_ids: pieceIds,
      }
    })
    .filter((b) => b.piece_ids.length > 0)
}
