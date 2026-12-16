import pb from '@/lib/pocketbase/client'

/** ID do usuário logado (a regra de criação da coleção exige `owner`). */
function meId(): string {
  return pb.authStore.record?.id || ''
}

/**
 * Blocos da maleta — modelo LISTA-RASCUNHO com posição explícita (v0.0.387).
 *
 * Cada item do rascunho sabe ONDE está: `block_seq` (número do bloco, 1-based;
 * vazio/0 = fora de bloco, bloco corrente) e `list_order` (posição explícita na
 * lista). A pertença fica GRAVADA no item — nada é recalculado por
 * ocorrências, nada é consolidado, nada é reordenado ao abrir a maleta: a
 * lista aparece exatamente como salva.
 *
 * Regras de inclusão:
 * - Item repetido (mesmo produto) → mesmo bloco do primeiro incluído (a linha
 *   é a mesma; a quantidade aumenta — pertença idêntica);
 * - Item incluído com bloco-alvo selecionado → entra NAQUELE bloco, na posição
 *   sequencial seguinte (assignPosition);
 * - "Separar Bloco" fecha o bloco corrente (closeCurrentBlock): os itens sem
 *   bloco viram o novo bloco e o próximo item inicia o bloco seguinte.
 */

/** Estado derivado, pronto para o quadro de totais. */
export interface DeliveryBlocksState {
  /** Quantidade de peças de cada bloco (ordem dos blocos, 0-based). */
  closedBlocks: number[]
}

/** Item do rascunho com a posição gravada (campos da coleção). */
export interface PositionedDraftItem {
  id: string
  product_id?: string
  quantity?: number
  block_seq?: number
  list_order?: number
}

/** Ref genérica (compat) de item com posição. */
export type DraftItemRef = PositionedDraftItem

export function normalizeSeq(raw: unknown): number {
  return Math.max(0, Math.floor(Number(raw) || 0))
}

export function normalizeOrder(raw: unknown): number {
  return Math.floor(Number(raw) || 0)
}

/** Estado (contagem por bloco) a partir dos ITENS posicionados. */
export function buildBlocksStateFromItems(items: PositionedDraftItem[]): DeliveryBlocksState {
  const counts: number[] = []
  for (const it of items || []) {
    const seq = normalizeSeq(it?.block_seq)
    if (seq <= 0) continue
    const qty = Math.max(1, Math.floor(Number(it?.quantity) || 1))
    const i = seq - 1
    while (counts.length <= i) counts.push(0)
    counts[i] += qty
  }
  return { closedBlocks: counts }
}

export const deliveryBlocksService = {
  /**
   * Números de bloco EXISTENTES na maleta, em ordem (1..N): derivados dos
   * itens gravados, preenchendo buracos de blocos que esvaziaram.
   */
  async blockSeqs(resellerId: string): Promise<number[]> {
    const records = await pb
      .collection('reseller_delivery_drafts')
      .getFullList<{ block_seq?: number }>({
        filter: `reseller = '${resellerId}'`,
        fields: 'block_seq',
      })
    const maxSeq = records.reduce((m, r) => Math.max(m, normalizeSeq(r?.block_seq)), 0)
    const seqs: number[] = []
    for (let s = 1; s <= maxSeq; s++) seqs.push(s)
    return seqs
  },

  /** Carrega os itens (posição gravada) do PocketBase. */
  async loadItems(resellerId: string): Promise<PositionedDraftItem[]> {
    const records = await pb
      .collection('reseller_delivery_drafts')
      .getFullList<PositionedDraftItem>({ filter: `reseller = '${resellerId}'` })
    return Array.isArray(records) ? records : []
  },

  /** Maior list_order gravado (0 quando a maleta está vazia). */
  async maxListOrder(resellerId: string): Promise<number> {
    const records = await pb
      .collection('reseller_delivery_drafts')
      .getFullList<{ list_order?: number }>({
        filter: `reseller = '${resellerId}'`,
        fields: 'list_order',
      })
    return records.reduce((m, r) => Math.max(m, normalizeOrder(r?.list_order)), 0)
  },

  /**
   * Posição do novo item: `block_seq` do bloco-alvo (0 = bloco corrente) e
   * `list_order` sequencial seguinte (máximo gravado + 1). A exibição agrupa
   * por block_seq e ordena por list_order dentro de cada grupo, então um
   * item direcionado a um bloco antigo cai DENTRO da fronteira dele.
   */
  async assignPosition(resellerId: string, targetBlockSeq: number | null): Promise<number> {
    const seq = Math.max(0, Math.floor(Number(targetBlockSeq) || 0))
    const maxOrder = await this.maxListOrder(resellerId)
    return maxOrder + 1
  },

  /**
   * Bloco de um produto já incluído na maleta (regra da peça REPETIDA): a
   * primeira ocorrência define o bloco — o campo da coleção é `product_id`.
   */
  async locateBlockForProduct(resellerId: string, productId: string): Promise<number | null> {
    const records = await pb
      .collection('reseller_delivery_drafts')
      .getFullList<{ block_seq?: number }>({
        filter: `reseller = '${resellerId}' && product_id = '${productId}'`,
        fields: 'block_seq',
        sort: 'list_order',
      })
    const first = (records || []).find((r) => normalizeSeq(r?.block_seq) > 0)
    return first ? normalizeSeq(first.block_seq) : null
  },

  /**
   * "Separar Bloco": todos os itens SEM bloco viram o bloco novo (seq =
   * último existente + 1). O próximo item inicia o bloco seguinte.
   * Além de gravar o block_seq nos itens, cria o REGISTRO do bloco na coleção
   * `delivery_blocks` ({ reseller, owner, seq, pieces, piece_ids }).
   */
  async closeCurrentBlock(resellerId: string, resellerName = ''): Promise<number> {
    const items = await this.loadItems(resellerId)
    const unblocked = items.filter((it) => normalizeSeq(it?.block_seq) <= 0)
    if (unblocked.length === 0) return 0
    const nextSeq = items.reduce((m, it) => Math.max(m, normalizeSeq(it?.block_seq)), 0) + 1
    for (const it of unblocked) {
      await pb.collection('reseller_delivery_drafts').update(it.id, { block_seq: nextSeq })
    }

    // Registro do bloco na coleção delivery_blocks (piece_ids = id do produto × qty)
    try {
      const pieces = unblocked.reduce((acc, it) => acc + Math.max(1, it.quantity || 1), 0)
      const pieceIds: string[] = []
      const sorted = [...unblocked].sort(
        (a, b) => normalizeOrder(a?.list_order) - normalizeOrder(b?.list_order),
      )
      for (const it of sorted) {
        const pid = String(it?.product_id || '')
        const qty = Math.max(1, it.quantity || 1)
        for (let i = 0; i < qty; i++) {
          if (pid) pieceIds.push(pid)
        }
      }
      await pb.collection('delivery_blocks').create({
        owner: meId(),
        reseller: resellerId,
        seq: nextSeq,
        pieces,
        piece_ids: pieceIds,
      })
      void resellerName
    } catch (err) {
      console.error('Erro ao criar o registro do bloco em delivery_blocks:', err)
      throw err
    }
    return nextSeq
  },

  /** Apaga blocos (entrega concluída): com o modelo por item, nada a fazer. */
  async clear(_resellerId: string) {
    void _resellerId
  },
}
