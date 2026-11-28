import pb from '@/lib/pocketbase/client'
import { Product } from '@/types'

/**
 * Rascunho da maleta em montagem (montagem da entrega) — persistência em tempo
 * real no PocketBase. Um registro por item na coleção `reseller_delivery_drafts`
 * (criada na migração 20261126130002). Regras de acesso da coleção: o usuário só
 * lista/altera os próprios rascunhos (owner = auth). Assim, abrir a página em
 * outro dispositivo mostra a mesma lista, sem clicar em salvar.
 *
 * Cada linha guarda `product_json` (snapshot do produto na hora da inclusão, com
 * foto/código/preço/estoque) para que a lista seja reconstruída fielmente mesmo
 * se o produto mudar depois.
 */

export interface DraftBasketItem {
  id: string // id do registro do rascunho no PocketBase
  product: Product
  quantity: number
  selling_price: number
}

interface DraftRecord {
  id: string
  product_id: string
  variation_id?: string
  quantity: number
  selling_price?: number
  product_json: Product | string
  added_seq?: number
  updated?: string
}

function parseProductJson(raw: DraftRecord['product_json']): Product | null {
  if (!raw) return null
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as Product
    } catch {
      return null
    }
  }
  return raw
}

export const deliveryDraftService = {
  /** Lista os rascunhos da revendedora para o usuário logado (mais recentes primeiro). */
  async list(resellerId: string): Promise<DraftBasketItem[]> {
    const records = await pb.collection('reseller_delivery_drafts').getFullList<DraftRecord>({
      filter: `reseller = '${resellerId}'`,
      sort: '-created',
    })
    const items: DraftBasketItem[] = []
    for (const rec of records) {
      const product = parseProductJson(rec.product_json)
      if (!product?.id) continue
      items.push({
        id: rec.id,
        product,
        quantity: Number(rec.quantity) || 1,
        selling_price: Number(rec.selling_price) || product.selling_price || 0,
      })
    }
    return items
  },

  /** Adiciona (ou incrementa) um item no rascunho. Sem botão salvar: grava na hora. */
  async add(
    resellerId: string,
    product: Product,
    quantity: number,
    sellingPrice: number,
  ): Promise<DraftBasketItem> {
    const created = await pb.collection('reseller_delivery_drafts').create<DraftRecord>({
      reseller: resellerId,
      owner: pb.authStore.record?.id,
      product_id: product.id,
      variation_id: product.selected_variation_id || '',
      quantity,
      selling_price: sellingPrice,
      product_json: JSON.stringify(product),
      added_seq: Date.now(),
    })
    return {
      id: created.id,
      product,
      quantity,
      selling_price: sellingPrice,
    }
  },

  async updateQuantity(draftId: string, quantity: number) {
    await pb.collection('reseller_delivery_drafts').update(draftId, { quantity })
  },

  async remove(draftId: string) {
    await pb.collection('reseller_delivery_drafts').delete(draftId)
  },

  /** Apaga todos os rascunhos da revendedora p/ o usuário logado (entrega concluída). */
  async clear(resellerId: string) {
    const records = await pb.collection('reseller_delivery_drafts').getFullList<DraftRecord>({
      filter: `reseller = '${resellerId}'`,
      fields: 'id',
    })
    for (const rec of records) {
      await pb.collection('reseller_delivery_drafts').delete(rec.id)
    }
  },
}
