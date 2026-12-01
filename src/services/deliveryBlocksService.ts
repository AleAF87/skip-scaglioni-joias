import pb from '@/lib/pocketbase/client'

/**
 * Blocos da montagem da maleta — cada bloco guarda a LISTA de IDs das peças
 * (produtos) que fazem parte dele, na ordem em que foram lidas.
 *
 * Persistência: PocketBase, coleção `delivery_blocks` (um registro por bloco,
 * com `seq` = ordem de criação e `piece_ids` = array de IDs de produtos).
 * A limpeza acontece ao confirmar a entrega oficial — nunca afeta o rascunho
 * do PocketBase nem a entrega oficial.
 *
 * A lista da maleta é mais-recente-primeiro: o TOPO da lista são as peças
 * ainda sem bloco, seguidas dos blocos do mais recente (última `seq`) para o
 * mais antigo (`seq` 1). As peças do bloco N são a faixa cumulativa da lista
 * (ver locateBlockForItem).
 */

export interface DeliveryBlocksState {
  /** Quantidade de peças de cada bloco já fechado, na ordem de criação. */
  closedBlocks: number[]
  /** Peças lançadas desde o último corte (bloco em aberto / andamento). */
  openBlockPieces: number
}

export interface BlockRecord {
  id: string
  reseller: string
  owner: string
  seq: number
  piece_ids?: string[]
}

export interface BlocksPosition {
  /** Peças ainda sem bloco (topo da lista, acima de todas as divisórias). */
  unblockCount: number
  /** Índice do bloco na lista `closedBlocks` (0-based) em que a peça está. */
  blockIndex: number | null
}

function blockPieceIds(r: BlockRecord): string[] {
  return Array.isArray(r.piece_ids) ? r.piece_ids.filter((x): x is string => !!x) : []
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
 * Remove a peça de índice `itemIndex` (na lista mais-recente-primeiro) do bloco
 * em que ela está — uma ocorrência por unidade removida da maleta. `draftItems`
 * é a lista ANTES da remoção, para mapear o índice até o bloco. Bloco que fica
 * vazio é APAGADO e os demais são RENUMERADOS (seq = 1, 2, 3…). Persistido no
 * PocketBase; retorna o novo estado.
 */
export const deliveryBlocksService = {
  /** Carrega os blocos fechados da revendedora (ordem de criação). */
  async get(resellerId: string): Promise<DeliveryBlocksState> {
    return toState(await this.listRecords(resellerId))
  },

  async listRecords(resellerId: string): Promise<BlockRecord[]> {
    return pb.collection('delivery_blocks').getFullList<BlockRecord>({
      filter: `reseller = '${resellerId}'`,
      sort: 'seq',
    })
  },

  /** Fecha um bloco com a LISTA de IDs das peças lançadas desde o último corte. */
  async addBlock(resellerId: string, pieceIds: string[]): Promise<DeliveryBlocksState> {
    const existing = await this.listRecords(resellerId)
    const nextSeq = existing.reduce((max, r) => Math.max(max, Number(r.seq) || 0), 0) + 1
    await pb.collection('delivery_blocks').create<BlockRecord>({
      reseller: resellerId,
      owner: pb.authStore.record?.id,
      seq: nextSeq,
      piece_ids: pieceIds,
    })
    return toState([
      ...existing,
      { id: 'new', reseller: resellerId, owner: '', seq: nextSeq, piece_ids: pieceIds },
    ])
  },

  /** Coloca o ID da peça lida no bloco-alvo (0-based, ordem de criação). */
  async addItemToBlock(
    resellerId: string,
    blockIndex: number,
    productId: string,
  ): Promise<DeliveryBlocksState> {
    const records = await this.listRecords(resellerId)
    if (records.length === 0) return toState(records)
    const target = records[Math.min(Math.max(blockIndex, 0), records.length - 1)]
    const ids = blockPieceIds(target)
    ids.push(productId)
    await pb.collection('delivery_blocks').update<BlockRecord>(target.id, { piece_ids: ids })
    return toState([...records.filter((r) => r.id !== target.id), { ...target, piece_ids: ids }])
  },

  /** Tira uma ocorrência do produto do bloco em que a peça estava. */
  async removeItemPiece(
    resellerId: string,
    blockIndex: number,
    itemIndex: number,
    draftItemsBeforeRemoval: { product: { id: string } }[],
  ): Promise<DeliveryBlocksState> {
    const records = await this.listRecords(resellerId)
    if (records.length === 0) return toState(records)
    // Quantas ocorrências do produto vêm ANTES deste item na faixa do bloco.
    const productId = draftItemsBeforeRemoval[itemIndex]?.product?.id
    if (!productId) return toState(records)
    const occurrencesBefore = draftItemsBeforeRemoval
      .slice(0, itemIndex)
      .filter((it) => it.product?.id === productId).length

    const sorted = [...records].sort((a, b) => a.seq - b.seq)
    const target = sorted[Math.min(Math.max(blockIndex, 0), sorted.length - 1)]
    const ids = blockPieceIds(target)
    // Retira a (occurrencesBefore + 1)-ésima ocorrência do produto no bloco.
    let seen = -1
    const nextIds: string[] = []
    let removed = false
    for (const id of ids) {
      if (!removed && id === productId) {
        seen += 1
        if (seen === occurrencesBefore) {
          removed = true
          continue
        }
      }
      nextIds.push(id)
    }
    if (removed) {
      await pb.collection('delivery_blocks').update<BlockRecord>(target.id, {
        piece_ids: nextIds,
      })
    }
    if (nextIds.length === 0) {
      await pb.collection('delivery_blocks').delete(target.id)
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
    closedBlocks: sorted.map((r) => blockPieceIds(r).length),
    openBlockPieces: 0,
  }
}
