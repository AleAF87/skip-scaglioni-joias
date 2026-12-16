import pb from '@/lib/pocketbase/client'
import type { ResellerDelivery } from '@/types'

/**
 * Rascunho da maleta (v0.0.387): `list` retorna os itens com a posição gravada
 * (`block_seq`/`list_order`), ordenados por `list_order` — a lista aparece
 * exatamente como salva, sem recálculo.
 */
export interface DraftBasketItem {
  id: string
  reseller: string
  product_id: string
  quantity: number
  selling_price?: number
  /** Número do bloco (1-based); 0/vazio = fora de bloco (bloco corrente). */
  block_seq?: number
  /** Posição explícita na lista (1-based). */
  list_order?: number
  variation_id?: string
  variation_sku?: string
  code?: string
  created?: string
  updated?: string
}

export const deliveryDraftService = {
  /** Itens do rascunho da revendedora, na ordem salva (list_order). */
  async list(resellerId: string): Promise<DraftBasketItem[]> {
    if (!resellerId) return []
    const records = await pb.collection('reseller_delivery_drafts').getFullList<DraftBasketItem>({
      filter: `reseller = '${resellerId}'`,
      sort: 'list_order',
    })
    return Array.isArray(records) ? records : []
  },

  /** Adiciona um item ao rascunho (com posição explícita). */
  async add(
    resellerId: string,
    item: {
      product_id: string
      quantity: number
      selling_price?: number
      block_seq?: number
      list_order?: number
      variation_id?: string
      variation_sku?: string
      code?: string
    },
  ): Promise<DraftBasketItem> {
    const record = await pb.collection('reseller_delivery_drafts').create<DraftBasketItem>({
      reseller: resellerId,
      product_id: item.product_id,
      quantity: item.quantity,
      selling_price: item.selling_price || 0,
      block_seq: item.block_seq || 0,
      list_order: item.list_order || 0,
      variation_id: item.variation_id || '',
      variation_sku: item.variation_sku || '',
      code: item.code || '',
    })
    return record
  },

  /** Atualiza quantidade (e posição, se informada) de um item do rascunho. */
  async update(
    id: string,
    data: Partial<Pick<DraftBasketItem, 'quantity' | 'block_seq' | 'list_order' | 'selling_price'>>,
  ): Promise<DraftBasketItem> {
    return pb.collection('reseller_delivery_drafts').update<DraftBasketItem>(id, data)
  },

  /** Remove um item do rascunho. */
  async remove(id: string): Promise<void> {
    await pb.collection('reseller_delivery_drafts').delete(id)
  },

  /** Apaga todo o rascunho da revendedora (entrega concluída). */
  async clear(resellerId: string): Promise<void> {
    if (!resellerId) return
    const records = await pb.collection('reseller_delivery_drafts').getFullList<DraftBasketItem>({
      filter: `reseller = '${resellerId}'`,
    })
    for (const r of records || []) {
      await pb.collection('reseller_delivery_drafts').delete(r.id)
    }
  },

  /** Salva o prazo de devolução numa entrega (maleta). */
  async saveReturnDeadline(deliveryId: string, returnDeadline: string): Promise<ResellerDelivery> {
    return pb
      .collection('reseller_deliveries')
      .update<ResellerDelivery>(deliveryId, { return_deadline: returnDeadline })
  },
}
