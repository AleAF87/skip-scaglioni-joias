import pb from '@/lib/pocketbase/client'

/**
 * Blocos da montagem da maleta — organização VISUAL apenas.
 *
 * Cada clique em "Separar Bloco" transforma tudo que foi lançado desde o último
 * corte em um bloco fechado (com a quantidade de peças daquele trecho). Depois
 * do corte, novas peças entram como "bloco em aberto" e assim por diante.
 *
 * Persistência: PocketBase, coleção `delivery_blocks` (um registro por bloco,
 * com `seq` = ordem de criação e `pieces` = qtde de peças daquele bloco).
 * A limpeza acontece ao confirmar a entrega oficial ou ao clicar em "Nova
 * Montagem" — nunca afeta o rascunho do PocketBase nem a entrega oficial.
 */

export interface DeliveryBlocksState {
  /** Peças de cada bloco já fechado, na ordem em que foram criados. */
  closedBlocks: number[]
  /** Peças lançadas desde o último corte (bloco em aberto / andamento). */
  openBlockPieces: number
}

interface BlockRecord {
  id: string
  reseller: string
  owner: string
  seq: number
  pieces: number
}

function toState(records: BlockRecord[]): DeliveryBlocksState {
  const sorted = [...records].sort((a, b) => a.seq - b.seq)
  return {
    closedBlocks: sorted.map((r) => Math.max(0, Number(r.pieces) || 0)),
    openBlockPieces: 0,
  }
}

export const deliveryBlocksService = {
  /** Carrega os blocos fechados da revendedora (ordem de criação). */
  async get(resellerId: string): Promise<DeliveryBlocksState> {
    const records = await pb.collection('delivery_blocks').getFullList<BlockRecord>({
      filter: `reseller = '${resellerId}'`,
      sort: 'seq',
    })
    return toState(records)
  },

  /** Fecha um bloco com as peças lançadas desde o último corte. */
  async addBlock(resellerId: string, pieces: number): Promise<DeliveryBlocksState> {
    const existing = await pb.collection('delivery_blocks').getFullList<BlockRecord>({
      filter: `reseller = '${resellerId}'`,
      sort: 'seq',
    })
    const nextSeq = existing.reduce((max, r) => Math.max(max, Number(r.seq) || 0), 0) + 1
    await pb.collection('delivery_blocks').create<BlockRecord>({
      reseller: resellerId,
      owner: pb.authStore.record?.id,
      seq: nextSeq,
      pieces: Math.max(0, Math.round(pieces)),
    })
    return toState([
      ...existing,
      { id: 'new', reseller: resellerId, owner: '', seq: nextSeq, pieces },
    ])
  },

  /** Apaga todos os blocos da revendedora (entrega concluída / nova montagem). */
  async clear(resellerId: string) {
    const records = await pb.collection('delivery_blocks').getFullList<BlockRecord>({
      filter: `reseller = '${resellerId}'`,
      fields: 'id',
    })
    for (const rec of records) {
      await pb.collection('delivery_blocks').delete(rec.id)
    }
  },
}
