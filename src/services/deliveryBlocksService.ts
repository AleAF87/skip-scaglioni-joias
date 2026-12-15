import pb from '@/lib/pocketbase/client'
import { DraftBasketItem } from '@/services/deliveryDraftService'

/**
 * Blocos da maleta — modelo LISTA-RASCUNHO com posição explícita (v0.0.385).
 *
 * Cada item do rascunho sabe ONDE está: `block_seq` (número do bloco, 1-based;
 * vazio = fora de bloco, topo da lista) e `list_order` (posição explícita na
 * lista). A pertença fica GRAVADA no item — nada é recalculado por
 * ocorrências, nada é consolidado, nada é reordenado ao abrir a maleta: a
 * lista aparece exatamente como salva.
 *
 * Regras de inclusão:
 * - Item repetido (mesmo produto) → mesmo bloco do primeiro incluído (a linha
 *   é a mesma; a quantidade aumenta — pertença idêntica);
 * - Item incluído com bloco-alvo selecionado → entra naquele bloco;
 * - "Separar Bloco" fecha o bloco corrente: os itens sem bloco viram o novo
 *   bloco e o próximo item inicia o bloco seguinte.
 */

/** Estado derivado, pronto para o quadro de totais e o Termo. */
export interface DeliveryBlocksState {
  /** Quantidade de peças de cada bloco (ordem de criação, 0-based). */
  closedBlocks: number[]
}

export interface BlockRecord {
  id: string
  reseller: string
  owner: string
  /** Ordem de criação (1, 2, 3…). */
  seq: number
  /** IDs das peças do bloco, na ordem gravada. */
  piece_ids: string[]
}

/** Item do rascunho com a posição gravada (campos novos do PocketBase). */
export interface DraftItemRef {
  id: string
  block_seq?: number
  list_order?: number
  quantity?: number
}

/** Estado a partir dos ITENS da maleta (fonte da verdade = gravação por item). */
export function buildBlocksStateFromItems(items: DraftItemRef[]): DeliveryBlocksState {
  const counts: number[] = []
  for (const it of items) {
    const seq = Math.floor(Number(it?.block_seq) || 0)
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
   * itens gravados, preenchendo buracos de blocos que esvaziaram após remoções.
   */
  async blockSeqs(resellerId: string): Promise<number[]> {
    const records = await pb
      .collection('reseller_delivery_drafts')
      .getFullList<{ block_seq?: number }>({
        filter: `reseller = '${resellerId}'`,
        fields: 'block_seq',
      })
    const maxSeq = records.reduce((m, r) => Math.max(m, Math.floor(Number(r?.block_seq) || 0)), 0)
    const seqs: number[] = []
    for (let s = 1; s <= maxSeq; s++) seqs.push(s)
    return seqs
  },

  /** Registros dos blocos da revendedora (ordem de criação), p/ blocksSnapshot. */
  async listRecords(resellerId: string): Promise<BlockRecord[]> {
    const seqs = await this.blockSeqs(resellerId)
    return seqs.map((seq) => ({
      id: `seq-${seq}`,
      reseller: resellerId,
      owner: pb.authStore.record?.id || '',
      seq,
      piece_ids: [],
    }))
  },

  /**
   * "Separar Bloco": todos os itens SEM bloco viram o bloco novo (seq =
   * último existente + 1). O próximo item inicia o bloco seguinte.
   */
  async closeCurrentBlock(resellerId: string): Promise<number> {
    const items = await this.loadItems(resellerId)
    const unblocked = items.filter((it) => Math.floor(Number(it?.block_seq) || 0) <= 0)
    if (unblocked.length === 0) return 0
    const nextSeq =
      items.reduce((m, it) => Math.max(m, Math.floor(Number(it?.block_seq) || 0)), 0) + 1
    for (const it of unblocked) {
      await pb.collection('reseller_delivery_drafts').update(it.id, { block_seq: nextSeq })
    }
    return nextSeq
  },

  /** Apaga blocos (entrega concluída): com o modelo por item, nada a fazer. */
  async clear(_resellerId: string) {
    void _resellerId
  },

  /** Carrega os itens (posição gravada) do PocketBase. */
  async loadItems(resellerId: string): Promise<DraftItemRef[]> {
    const records = await pb
      .collection('reseller_delivery_drafts')
      .getFullList<DraftItemRef>({ filter: `reseller = '${resellerId}'` })
    return Array.isArray(records) ? records : []
  },
}
