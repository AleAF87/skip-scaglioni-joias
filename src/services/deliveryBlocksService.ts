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
 *
 * A lista da maleta é mais-recente-primeiro: o TOPO da lista são as peças
 * ainda sem bloco, seguidas dos blocos do mais recente (última `seq`) para o
 * mais antigo (`seq` 1). As peças do bloco N são as da faixa cumulativa
 * (soma dos blocos de seq > N, soma dos blocos de seq > N + pieces[N]).
 */

export interface DeliveryBlocksState {
  /** Peças de cada bloco já fechado, na ordem em que foram criados. */
  closedBlocks: number[]
  /** Peças lançadas desde o último corte (bloco em aberto / andamento). */
  openBlockPieces: number
}

export interface BlockRecord {
  id: string
  reseller: string
  owner: string
  seq: number
  pieces: number
}

export interface BlocksPosition {
  /** Peças ainda sem bloco (topo da lista, acima de todas as divisórias). */
  unblockCount: number
  /** Índice do bloco na lista `closedBlocks` (0-based) em que a peça está. */
  blockIndex: number | null
}

/**
 * Localiza a peça de índice `itemIndex` (na lista mais-recente-primeiro) dentro
 * dos blocos: acima do primeiro corte ficam as peças sem bloco; depois vêm os
 * blocos do mais recente para o mais antigo.
 */
export function locateBlockForItem(state: DeliveryBlocksState, itemIndex: number): BlocksPosition {
  const positionFromEnd = itemIndex // topo = 0 = fim do lançamento
  let cursor = positionFromEnd // consumo a partir do topo (sem bloco)
  const unblock = state.openBlockPieces
  if (cursor < unblock) return { unblockCount: unblock, blockIndex: null }
  cursor -= unblock
  // Blocos do mais recente para o mais antigo
  for (let i = state.closedBlocks.length - 1; i >= 0; i--) {
    const pieces = state.closedBlocks[i]
    if (cursor < pieces) return { unblockCount: unblock, blockIndex: i }
    cursor -= pieces
  }
  // Passou de todos os blocos: peça mais antiga que qualquer corte → sem bloco
  return { unblockCount: unblock, blockIndex: null }
}

export function totalClosedPieces(state: DeliveryBlocksState): number {
  return state.closedBlocks.reduce((a, b) => a + b, 0)
}

/**
 * Remove `count` peça(s) do bloco `blockIndex` (0-based, ordem de criação),
 * apaga blocos que ficarem vazios e renumera os demais para não haver buracos.
 * Retorna os registros atualizados (a página recarrega o estado com eles).
 */
export const deliveryBlocksService = {
  /** Carrega os blocos fechados da revendedora (ordem de criação). */
  async get(resellerId: string): Promise<DeliveryBlocksState> {
    const records = await this.listRecords(resellerId)
    return toState(records)
  },

  async listRecords(resellerId: string): Promise<BlockRecord[]> {
    return pb.collection('delivery_blocks').getFullList<BlockRecord>({
      filter: `reseller = '${resellerId}'`,
      sort: 'seq',
    })
  },

  /** Fecha um bloco com as peças lançadas desde o último corte. */
  async addBlock(resellerId: string, pieces: number): Promise<DeliveryBlocksState> {
    const existing = await this.listRecords(resellerId)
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

  /**
   * Decrementa `count` peças do bloco de índice `blockIndex` (0-based, ordem de
   * criação). Bloco que fica com 0 peças é APAGADO e os demais são RENUMERADOS
   * (seq = 1, 2, 3…) para que "Bloco 2" vire "Bloco 1". Persistido no
   * PocketBase; retorna o novo estado já com as quantidades atualizadas.
   */
  async removePieces(
    resellerId: string,
    blockIndex: number,
    count = 1,
  ): Promise<DeliveryBlocksState> {
    const records = await this.listRecords(resellerId)
    if (records.length === 0) return toState(records)
    const target = records[Math.min(Math.max(blockIndex, 0), records.length - 1)]
    const remaining = Math.max(0, (Number(target.pieces) || 0) - Math.max(1, Math.round(count)))
    if (remaining === 0) {
      await pb.collection('delivery_blocks').delete(target.id)
    } else {
      await pb.collection('delivery_blocks').update<BlockRecord>(target.id, { pieces: remaining })
    }
    // Renumeração: todos os blocos restantes, em ordem, recebem seq = 1, 2, 3…
    const after = await this.listRecords(resellerId)
    for (let i = 0; i < after.length; i++) {
      if ((Number(after[i].seq) || 0) !== i + 1) {
        await pb.collection('delivery_blocks').update<BlockRecord>(after[i].id, { seq: i + 1 })
      }
    }
    return toState(after)
  },

  /** Apaga todos os blocos da revendedora (entrega concluída / nova montagem). */
  async clear(resellerId: string) {
    const records = await this.listRecords(resellerId)
    for (const rec of records) {
      await pb.collection('delivery_blocks').delete(rec.id)
    }
  },
}

function toState(records: BlockRecord[]): DeliveryBlocksState {
  const sorted = [...records].sort((a, b) => a.seq - b.seq)
  return {
    closedBlocks: sorted.map((r) => Math.max(0, Number(r.pieces) || 0)),
    openBlockPieces: 0,
  }
}
