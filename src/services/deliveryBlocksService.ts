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
 * mais antigo (`seq` 1).
 *
 * Modelo de pertença (v0.0.338): TODO bloco é definido pela sua lista
 * `piece_ids` cruzada com as peças REAIS da maleta. A contagem de um bloco é
 * o número de ocorrências dos seus IDs entre as peças reais — logo, peça
 * deletada tira do bloco certo (por ID, contando ocorrências para itens
 * repetidos), peça que não existe mais não retém contagem fantasma e, se a
 * maleta esvazia, todos os blocos ficam zerados. Peças lançadas após o
 * último corte ficam explicitamente fora de qualquer bloco.
 *
 * Retrocompatibilidade (v0.0.338): blocos gravados no modelo antigo têm
 * `pieces` (número) e `piece_ids` vazio — são tratados como bloco SEM lista
 * de IDs: continuam existindo (com a contagem do modelo antigo) e não quebram
 * o render, mas não alocam peças nem geram divisória.
 */

/** Estado derivado e já cruzado com as peças reais da maleta. */
export interface DeliveryBlocksState {
  /** Quantidade REAL de peças de cada bloco (ordem de criação, 0-based). */
  closedBlocks: number[]
  /** Legado: nunca usado — peças fora de bloco não pertencem a bloco nenhum. */
  openBlockPieces: number
}

export interface BlockRecord {
  id: string
  reseller: string
  owner: string
  seq: number
  piece_ids?: string[]
  /** Legado (modelo antigo): contagem do bloco quando não há lista de IDs. */
  pieces?: number
}

export interface BlocksPosition {
  /** Peças ainda sem bloco (topo da lista, acima de todas as divisórias). */
  unblockCount: number
  /** Índice do bloco (0-based, ordem de criação) em que a peça está, ou null. */
  blockIndex: number | null
}

/** Registros ordenados por seq, tolerando entrada não-array (defesa extra). */
export function sortedRecords(records: BlockRecord[] | null | undefined): BlockRecord[] {
  const list = Array.isArray(records) ? records : []
  return [...list].sort((a, b) => (Number(a?.seq) || 0) - (Number(b?.seq) || 0))
}

function blockPieceIds(r: BlockRecord | null | undefined): string[] {
  if (!r) return []
  // Registro antigo sem `piece_ids` (ou com valor não-array — ex. `pieces`
  // numérico do modelo legado) é um bloco SEM lista de IDs.
  return Array.isArray(r.piece_ids) ? r.piece_ids.filter((x): x is string => !!x) : []
}

/** Compara duas listas de IDs elemento a elemento (ordem importa). */
function sameIdList(a: string[] | undefined, b: string[] | undefined): boolean {
  const x = Array.isArray(a) ? a : []
  const y = Array.isArray(b) ? b : []
  return x.length === y.length && x.every((v, i) => v === y[i])
}

/** IDs por bloco, ordem de criação (0-based = índice do array). */
function blockIdLists(records: BlockRecord[] | null | undefined): string[][] {
  return sortedRecords(records).map(blockPieceIds)
}

/**
 * Conta, para cada bloco, quantas de suas peças EXISTEM na maleta atual
 * (draftItemIds = IDs dos produtos na lista real, uma entrada por unidade).
 * É a contagem exibida: bloco cujas peças saíram da maleta fica zerado.
 * Bloco legado (sem lista de IDs) preserva a contagem do modelo antigo.
 */
function realPieceCounts(records: BlockRecord[], draftItemIds: string[]): number[] {
  const ids = blockIdLists(records)
  const available = new Map<string, number>()
  for (const id of draftItemIds) available.set(id, (available.get(id) || 0) + 1)
  const consumed = new Map<string, number>()
  return records.map((r, i) => {
    const blockIds = ids[i]
    if (blockIds.length === 0) {
      // Legado: sem IDs, a contagem é o campo `pieces` do modelo antigo.
      return Math.max(0, Math.floor(Number(r?.pieces) || 0))
    }
    let count = 0
    for (const id of blockIds) {
      const have = available.get(id) || 0
      const used = consumed.get(id) || 0
      if (used < have) {
        consumed.set(id, used + 1)
        count += 1
      }
    }
    return count
  })
}

/**
 * Consumência compartilhada entre blocos: quantas ocorrências de cada ID
 * ainda existem na maleta depois do que os blocos anteriores (ordem de
 * criação) já consumiram. Usada pela rotina de consistência para aparar a
 * lista de cada bloco às peças REAIS que lhe cabem.
 */
function consumeRealPieces(
  ids: string[],
  available: Map<string, number>,
  consumed: Map<string, number>,
): string[] {
  const real: string[] = []
  for (const id of ids) {
    const have = available.get(id) || 0
    const used = consumed.get(id) || 0
    if (used < have) {
      consumed.set(id, used + 1)
      real.push(id)
    }
  }
  return real
}

/**
 * Ordena a lista da maleta (mais-recente-primeiro) de forma coerente com a
 * pertenças das peças aos blocos: itens SEM bloco primeiro (topo, ordem atual),
 * seguidos dos blocos do mais antigo para o mais recente — o mesmo critério da
 * divisória. Itens de um mesmo bloco ficam agrupados e contíguos, eliminando a
 * contradição entre pertenças por piece_ids e posição física no rascunho.
 * Itens com quantity > 1 nunca são divididos: seguem juntos no primeiro bloco
 * que contenha o produto (ou no topo, se não pertencer a nenhum).
 */
export function sortDraftItemsForBlocks<T>(
  items: T[],
  blockRecords: BlockRecord[] | null | undefined,
): T[] {
  const sorted = sortedRecords(blockRecords)
  const blockIds = blockIdLists(sorted)
  if (blockIds.length === 0) return items
  const getPid = (it: T) =>
    (it as unknown as { product?: { id?: string } } | null)?.product?.id || ''
  const noBlock: T[] = []
  const grouped: T[][] = blockIds.map(() => [])
  for (const it of items) {
    const pid = getPid(it)
    let target = -1
    for (let b = blockIds.length - 1; b >= 0; b--) {
      if (blockIds[b].includes(pid)) {
        target = b
        break
      }
    }
    if (target < 0) noBlock.push(it)
    else grouped[target].push(it)
  }
  // Sem bloco no topo; blocos do mais antigo (índice 0) para o mais recente.
  return [...noBlock, ...grouped.flat()]
}

/**
 * Estado derivado dos registros de bloco cruzado com as peças reais da maleta
 * (draftItemIds: uma entrada por unidade, em qualquer ordem).
 */
export function buildBlocksState(
  records: BlockRecord[] | null | undefined,
  draftItemIds: string[],
): DeliveryBlocksState {
  return {
    closedBlocks: realPieceCounts(sortedRecords(records), draftItemIds),
    openBlockPieces: 0,
  }
}

/**
 * Localiza a peça de índice `itemIndex` (na lista mais-recente-primeiro) nos
 * blocos, pela pertença REAL: percorre a lista da maleta do topo (sem bloco)
 * para o fim consumindo as ocorrências de cada bloco, do mais recente para o
 * mais antigo. Itens de quantity > 1 contam como várias ocorrências seguidas.
 */
export function locateBlockForItem(
  records: BlockRecord[] | null | undefined,
  draftItems: { product?: { id?: string }; quantity?: number }[],
  itemIndex: number,
): BlocksPosition {
  const sorted = sortedRecords(records)
  const blockIds = blockIdLists(sorted)
  const counts = realPieceCounts(
    sorted,
    draftItems.map((it) => it?.product?.id || ''),
  )

  const itemBlock: (number | null)[] = draftItems.map(() => null)
  const remaining = [...counts]
  for (let i = 0; i < draftItems.length; i++) {
    const pid = draftItems[i]?.product?.id || ''
    if (!pid) continue
    for (let b = blockIds.length - 1; b >= 0; b--) {
      if (remaining[b] > 0 && blockIds[b].includes(pid)) {
        itemBlock[i] = b
        remaining[b] -= 1
        break
      }
    }
  }

  const unblock = itemBlock.filter((b) => b === null).length
  const blockIndex = itemBlock[itemIndex] ?? null
  return { unblockCount: unblock, blockIndex }
}

/**
 * Linhas de divisória de cada bloco na lista mais-recente-primeiro: para cada
 * bloco (ordem de criação), o ÍNDICE na lista da maleta onde ele começa —
 * derivado da mesma alocação por piece_ids (peças via "focar bloco" entram
 * onde foram inseridas e o divisor aparece na posição real).
 */
export function locateBlockDividers(
  records: BlockRecord[] | null | undefined,
  draftItems: { product?: { id?: string }; quantity?: number }[],
): (number | null)[] {
  const sorted = sortedRecords(records)
  const blockIds = blockIdLists(sorted)
  const counts = realPieceCounts(
    sorted,
    draftItems.map((it) => it?.product?.id || ''),
  )
  const itemBlock: (number | null)[] = draftItems.map(() => null)
  const remaining = [...counts]
  for (let i = 0; i < draftItems.length; i++) {
    const pid = draftItems[i]?.product?.id || ''
    if (!pid) continue
    for (let b = blockIds.length - 1; b >= 0; b--) {
      if (remaining[b] > 0 && blockIds[b].includes(pid)) {
        itemBlock[i] = b
        remaining[b] -= 1
        break
      }
    }
  }
  // Primeiro índice de cada bloco na lista (ou null quando o bloco está vazio).
  const dividers: (number | null)[] = blockIds.map(() => null)
  for (let i = draftItems.length - 1; i >= 0; i--) {
    const b = itemBlock[i]
    if (b !== null) dividers[b] = i
  }
  return dividers
}

export function totalClosedPieces(state: DeliveryBlocksState): number {
  return state.closedBlocks.reduce((a, b) => a + b, 0)
}

export const deliveryBlocksService = {
  /** Carrega os blocos fechados da revendedora (ordem de criação). */
  async get(resellerId: string, draftItemIds: string[] = []): Promise<DeliveryBlocksState> {
    return buildBlocksState(await this.listRecords(resellerId), draftItemIds)
  },

  async listRecords(resellerId: string): Promise<BlockRecord[]> {
    const raw = await pb.collection('delivery_blocks').getFullList<BlockRecord>({
      filter: `reseller = '${resellerId}'`,
      sort: 'seq',
    })
    return Array.isArray(raw) ? raw : []
  },

  /** Fecha um bloco com a LISTA de IDs das peças lançadas desde o último corte. */
  async addBlock(
    resellerId: string,
    pieceIds: string[],
    draftItemIds: string[] = [],
  ): Promise<DeliveryBlocksState> {
    const existing = await this.listRecords(resellerId)
    const nextSeq = existing.reduce((max, r) => Math.max(max, Number(r.seq) || 0), 0) + 1
    await pb.collection('delivery_blocks').create<BlockRecord>({
      reseller: resellerId,
      owner: pb.authStore.record?.id,
      seq: nextSeq,
      piece_ids: pieceIds,
    })
    return buildBlocksState(
      [
        ...existing,
        { id: 'new', reseller: resellerId, owner: '', seq: nextSeq, piece_ids: pieceIds },
      ],
      draftItemIds,
    )
  },

  /** Coloca o ID da peça lida no bloco-alvo (0-based, ordem de criação). */
  async addItemToBlock(
    resellerId: string,
    blockIndex: number,
    productId: string,
    draftItemIds: string[] = [],
  ): Promise<DeliveryBlocksState> {
    const records = await this.listRecords(resellerId)
    if (records.length === 0) return buildBlocksState(records, draftItemIds)
    const target = records[Math.min(Math.max(blockIndex, 0), records.length - 1)]
    const ids = blockPieceIds(target)
    ids.push(productId)
    await pb.collection('delivery_blocks').update<BlockRecord>(target.id, { piece_ids: ids })
    return buildBlocksState(
      [...records.filter((r) => r.id !== target.id), { ...target, piece_ids: ids }],
      draftItemIds,
    )
  },

  /**
   * Tira UMA ocorrência do produto do bloco em que a peça estava. `blockIndex`
   * é o bloco devolvido por locateBlockForItem (pertença real por ID, contando
   * ocorrências — remover 1 de 2 cópias só tira 1). Bloco que fica vazio é
   * APAGADO e os demais são RENUMERADOS (seq = 1, 2, 3…). Persistido no
   * PocketBase; retorna o novo estado.
   */
  async removeItemPiece(
    resellerId: string,
    blockIndex: number,
    productId: string,
    draftItemIds: string[] = [],
  ): Promise<DeliveryBlocksState> {
    const records = await this.listRecords(resellerId)
    if (records.length === 0) return buildBlocksState(records, draftItemIds)
    if (!productId) return buildBlocksState(records, draftItemIds)

    const sorted = sortedRecords(records)
    const target = sorted[Math.min(Math.max(blockIndex, 0), sorted.length - 1)]
    const ids = blockPieceIds(target)
    // Retira a primeira ocorrência do produto no bloco (a mais antiga): como a
    // contagem por ocorrências é simétrica, qualquer uma serve.
    const pos = ids.indexOf(productId)
    if (pos >= 0) {
      const nextIds = [...ids.slice(0, pos), ...ids.slice(pos + 1)]
      await pb.collection('delivery_blocks').update<BlockRecord>(target.id, {
        piece_ids: nextIds,
      })
      if (nextIds.length === 0) {
        await pb.collection('delivery_blocks').delete(target.id)
      }
    }
    // Renumeração: todos os blocos restantes, em ordem, recebem seq = 1, 2, 3…
    const after = await this.listRecords(resellerId)
    for (let i = 0; i < after.length; i++) {
      if ((Number(after[i].seq) || 0) !== i + 1) {
        await pb.collection('delivery_blocks').update<BlockRecord>(after[i].id, { seq: i + 1 })
      }
    }
    return buildBlocksState(after, draftItemIds)
  },

  /**
   * Rotina de consistência (v0.0.339): roda SEMPRE ao abrir a maleta.
   *
   * 1. Varre o rascunho (peças reais) e os registros de blocos e deriva a
   *    pertença de cada bloco pelas suas `piece_ids` cruzadas com as peças
   *    REAIS da maleta (por ocorrências, na ordem de criação dos blocos).
   * 2. Remove do bloco as IDs que não existem mais na maleta; bloco que fica
   *    SEM peça real é APAGADO (ex.: os "0 peça(s)" fantasma gravados).
   * 3. Bloco legado (só com `pieces`, sem lista de IDs) é tratado pela
   *    contagem antiga — e apagado quando essa contagem não corresponde a
   *    peças reais da maleta (maleta vazia ou contagem maior que a lista).
   * 4. NUNCA toca no rascunho: só blocos são limpos, e os restantes são
   *    RENUMERADOS (seq = 1, 2, 3…) e persistidos no PocketBase — o quadro, a
   *    Lista de Separação e o blocks_snapshot passam a refletir a realidade.
   *
   * Retorna os registros corrigidos (para o estado local da página).
   */
  async consolidate(resellerId: string, draftItemIds: string[] = []): Promise<BlockRecord[]> {
    const records = sortedRecords(await this.listRecords(resellerId))
    if (records.length === 0) return []
    const totalReal = draftItemIds.length

    const available = new Map<string, number>()
    for (const id of draftItemIds) available.set(id, (available.get(id) || 0) + 1)
    const consumed = new Map<string, number>()

    const kept: BlockRecord[] = []
    for (const r of records) {
      const ids = blockPieceIds(r)
      if (ids.length > 0) {
        // Modelo novo: mantém somente as IDs que ainda existem na maleta.
        const real = consumeRealPieces(ids, available, consumed)
        if (real.length > 0) kept.push({ ...r, piece_ids: real })
        else await pb.collection('delivery_blocks').delete(r.id)
      } else {
        // Legado: contagem do modelo antigo — vale somente se a maleta ainda
        // tem peças reais suficientes para ela fazer sentido.
        const legacy = Math.max(0, Math.floor(Number(r?.pieces) || 0))
        if (legacy > 0 && totalReal >= legacy) kept.push(r)
        else await pb.collection('delivery_blocks').delete(r.id)
      }
    }

    // Renumeração + persistência somente do que de fato mudou.
    for (let i = 0; i < kept.length; i++) {
      const r = kept[i]
      const patch: Partial<BlockRecord> = {}
      if ((Number(r.seq) || 0) !== i + 1) patch.seq = i + 1
      const original = records.find((o) => o.id === r.id)
      if (!sameIdList(original?.piece_ids, r.piece_ids)) patch.piece_ids = r.piece_ids
      r.seq = i + 1
      if (patch.seq !== undefined || patch.piece_ids !== undefined) {
        await pb.collection('delivery_blocks').update<BlockRecord>(r.id, patch)
      }
    }
    return kept
  },

  /** Apaga todos os blocos da revendedora (entrega concluída / nova montagem). */
  async clear(resellerId: string) {
    const records = await this.listRecords(resellerId)
    for (const rec of records) {
      await pb.collection('delivery_blocks').delete(rec.id)
    }
  },
}
