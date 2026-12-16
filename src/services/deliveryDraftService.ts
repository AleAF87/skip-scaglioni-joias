import pb from '@/lib/pocketbase/client'
import type { Product, ResellerDelivery } from '@/types'

/** ID do usuário logado (a regra de criação da coleção exige `owner`). */
function meId(): string {
  return pb.authStore.record?.id || ''
}

/**
 * Rascunho da maleta (v0.0.387): `list` retorna os itens com a posição gravada
 * (`block_seq`/`list_order`), ordenados por `list_order` — a lista aparece
 * exatamente como salva, sem recálculo. Cada item carrega o snapshot do produto
 * (`product`, hidratado de `product_json`) que a página e o modal de conferência
 * renderizam.
 */

/** Snapshot mínimo do produto gravado em `product_json`. */
type ProductSnapshot = Partial<Product> & { id: string }

function parseProductJson(raw: unknown, fallbackId: string, fallbackCode?: string): Product {
  let snapshot: ProductSnapshot | null = null
  if (typeof raw === 'string' && raw.trim()) {
    try {
      snapshot = JSON.parse(raw) as ProductSnapshot
    } catch {
      snapshot = null
    }
  } else if (raw && typeof raw === 'object') {
    snapshot = raw as ProductSnapshot
  }
  if (snapshot && snapshot.id) {
    return { code: fallbackCode || '', ...snapshot } as Product
  }
  // Fallback (linha legada sem snapshot utilizável): objeto mínimo para a UI.
  return {
    id: fallbackId,
    code: fallbackCode || '',
    quantity: 0,
  } as Product
}

export interface DraftBasketItem {
  id: string
  reseller: string
  product_id: string
  /** Snapshot do produto (hidratado de `product_json`) usado pela UI. */
  product: Product
  quantity: number
  selling_price?: number
  /** Número do bloco (1-based); 0/vazio = fora de bloco (bloco corrente). */
  block_seq?: number
  /** Posição explícita na lista (1-based). */
  list_order?: number
  /** Ordem de inclusão DENTRO do bloco (1-based; 0 em registros antigos). */
  added_seq?: number
  variation_id?: string
  variation_sku?: string
  code?: string
  created?: string
  updated?: string
}

/** Item de criação: o snapshot do produto é opcional — sem ele é buscado por ID. */
export interface AddDraftItemInput {
  product_id: string
  quantity: number
  selling_price?: number
  block_seq?: number
  list_order?: number
  added_seq?: number
  variation_id?: string
  variation_sku?: string
  code?: string
  product_json?: Product
}

const DRAFT_COLLECTION = 'reseller_delivery_drafts'

function recordToItem(rec: Record<string, unknown>): DraftBasketItem {
  const productId = String(rec.product_id || '')
  const code = typeof rec.code === 'string' ? rec.code : ''
  return {
    id: String(rec.id || ''),
    reseller: String(rec.reseller || ''),
    product_id: productId,
    product: parseProductJson(rec.product_json, productId, code),
    quantity: Number(rec.quantity) || 0,
    selling_price: rec.selling_price === undefined ? undefined : Number(rec.selling_price),
    block_seq: Number(rec.block_seq) || 0,
    list_order: Number(rec.list_order) || 0,
    added_seq: Number(rec.added_seq) || 0,
    variation_id: typeof rec.variation_id === 'string' ? rec.variation_id : '',
    variation_sku: typeof rec.variation_sku === 'string' ? rec.variation_sku : '',
    code,
    created: typeof rec.created === 'string' ? rec.created : undefined,
    updated: typeof rec.updated === 'string' ? rec.updated : undefined,
  }
}

export const deliveryDraftService = {
  /** Itens do rascunho da revendedora, na ordem salva (list_order). */
  async list(resellerId: string): Promise<DraftBasketItem[]> {
    if (!resellerId) return []
    const records = await pb.collection(DRAFT_COLLECTION).getFullList<Record<string, unknown>>({
      filter: `reseller = '${resellerId}'`,
      sort: 'list_order,id',
    })
    return (Array.isArray(records) ? records : []).map(recordToItem)
  },

  /** Adiciona um item ao rascunho (com posição explícita e snapshot do produto). */
  async add(resellerId: string, item: AddDraftItemInput): Promise<DraftBasketItem> {
    // Snapshot do produto: o recebido na leitura/clique ou, na falta dele,
    // o cadastro atual (o campo `product_json` é obrigatório na coleção).
    let snapshot = item.product_json
    if (!snapshot) {
      try {
        snapshot = (await pb.collection('products').getOne(item.product_id)) as Product
      } catch {
        snapshot = { id: item.product_id, code: item.code || '' } as Product
      }
    }
    const record = await pb.collection(DRAFT_COLLECTION).create<Record<string, unknown>>({
      owner: meId(),
      reseller: resellerId,
      product_id: item.product_id,
      quantity: item.quantity,
      selling_price: item.selling_price || 0,
      block_seq: item.block_seq || 0,
      list_order: item.list_order || 0,
      added_seq: item.added_seq || 0,
      variation_id: item.variation_id || '',
      variation_sku: item.variation_sku || '',
      code: item.code || snapshot.code || '',
      product_json: JSON.stringify(snapshot),
    })
    return recordToItem(record)
  },

  /** Atualiza quantidade (e posição, se informada) de um item do rascunho. */
  async update(
    id: string,
    data: Partial<Pick<DraftBasketItem, 'quantity' | 'block_seq' | 'list_order' | 'selling_price'>>,
  ): Promise<DraftBasketItem> {
    const record = await pb.collection(DRAFT_COLLECTION).update<Record<string, unknown>>(id, data)
    return recordToItem(record)
  },

  /** Remove um item do rascunho. */
  async remove(id: string): Promise<void> {
    await pb.collection(DRAFT_COLLECTION).delete(id)
  },

  /** Apaga todo o rascunho da revendedora (entrega concluída). */
  async clear(resellerId: string): Promise<void> {
    if (!resellerId) return
    const records = await pb.collection(DRAFT_COLLECTION).getFullList<{ id: string }>({
      filter: `reseller = '${resellerId}'`,
      fields: 'id',
    })
    for (const r of records || []) {
      await pb.collection(DRAFT_COLLECTION).delete(r.id)
    }
  },

  /** Salva o prazo de devolução numa entrega (maleta). */
  async saveReturnDeadline(deliveryId: string, returnDeadline: string): Promise<ResellerDelivery> {
    return pb
      .collection('reseller_deliveries')
      .update<ResellerDelivery>(deliveryId, { return_deadline: returnDeadline })
  },
}
