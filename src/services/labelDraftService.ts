import pb from '@/lib/pocketbase/client'

/**
 * Rascunho da geração de etiquetas + histórico de impressões — persistência no
 * PocketBase, no mesmo modelo da maleta (reseller_delivery_drafts /
 * deliveryDraftService): um registro por item, salvo automaticamente (sem botão),
 * para continuar a lista em outro dispositivo. Coleção `label_generation_records`
 * (criada na migração 20261128120001): o usuário só vê os próprios registros
 * (owner = auth); admin/superadmin veem todos.
 *
 * kind = 'draft'   → item da fila atual (payload_json = snapshot do produto).
 * kind = 'history' → impressão realizada (payload_json = { items, contentOptions,
 *                    templateId, printedAt }). Máx. 10 registros; não grava quando
 *                    a lista de produtos+quantidades é idêntica à última impressão.
 */

export interface LabelDraftItem {
  id: string // id do registro do rascunho no PocketBase
  /** Snapshot do produto na hora da inclusão (como o product_json da maleta). */
  product_json: unknown
  quantity: number
  added_seq: number
}

export interface LabelHistoryPayload {
  items: Array<{ code: string; quantity: number; description?: string; fullName?: string }>
  contentOptions?: { showCode: boolean; showFullName: boolean; showSellingPrice: boolean }
  templateId?: string
  printedAt: string
}

interface LabelRecord {
  id: string
  kind: 'draft' | 'history'
  product_id?: string
  quantity?: number
  selling_price?: number
  added_seq?: number
  payload_json: unknown
  created?: string
}

const COLLECTION = 'label_generation_records'

function parsePayload(raw: LabelRecord['payload_json']): unknown {
  if (!raw) return null
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw)
    } catch {
      return null
    }
  }
  return raw
}

export const labelDraftService = {
  /** Carrega a fila de rascunho do usuário logado (ordem de inclusão). */
  async listDraft(): Promise<LabelDraftItem[]> {
    const records = await pb.collection(COLLECTION).getFullList<LabelRecord>({
      filter: `kind = 'draft'`,
      sort: 'added_seq,id',
    })
    const items: LabelDraftItem[] = []
    for (const rec of records) {
      const payload = parsePayload(rec.payload_json)
      if (!payload) continue
      items.push({
        id: rec.id,
        product_json: payload,
        quantity: Math.max(1, Math.floor(Number(rec.quantity) || 1)),
        added_seq: Number(rec.added_seq) || 0,
      })
    }
    return items
  },

  /** Adiciona um item ao rascunho (grava na hora, sem botão). */
  async addDraftItem(
    productId: string,
    payload: unknown,
    quantity: number,
    addedSeq?: number,
  ): Promise<string> {
    const created = await pb.collection(COLLECTION).create<LabelRecord>({
      owner: pb.authStore.record?.id,
      kind: 'draft',
      product_id: productId,
      quantity,
      added_seq: addedSeq ?? Date.now(),
      payload_json: JSON.stringify(payload),
    })
    return created.id
  },

  async updateDraftQuantity(draftId: string, quantity: number) {
    await pb.collection(COLLECTION).update(draftId, { quantity })
  },

  async removeDraftItem(draftId: string) {
    await pb.collection(COLLECTION).delete(draftId)
  },

  /** Limpa toda a fila de rascunho do usuário (fila zerada / troca de gabarito etc.). */
  async clearDraft() {
    const records = await pb.collection(COLLECTION).getFullList<LabelRecord>({
      filter: `kind = 'draft'`,
      fields: 'id',
    })
    for (const rec of records) {
      await pb.collection(COLLECTION).delete(rec.id)
    }
  },

  /**
   * Registra uma impressão no histórico (máx. 10, mais recentes primeiro).
   * NÃO grava se a lista de produtos+quantidades for idêntica à última impressão.
   * Falhas são silenciosas: imprimir nunca pode quebrar por causa do histórico.
   */
  async recordPrint(
    items: Array<{ code: string; quantity: number; description?: string; fullName?: string }>,
    contentOptions?: { showCode: boolean; showFullName: boolean; showSellingPrice: boolean },
    templateId?: string,
  ): Promise<void> {
    try {
      const history = await pb.collection(COLLECTION).getFullList<LabelRecord>({
        filter: `kind = 'history'`,
        sort: '-created',
        fields: 'id,payload_json',
      })

      // Compara apenas produtos+quantidades (ignora opções/gabarito da impressão).
      const keyOf = (list: Array<{ code: string; quantity: number }>) =>
        JSON.stringify(list.map((i) => [i.code, i.quantity]))
      const last = history[0]
      if (last) {
        const lastPayload = parsePayload(last.payload_json) as LabelHistoryPayload | null
        if (lastPayload && keyOf(lastPayload.items || []) === keyOf(items)) {
          return // lista idêntica à última impressão — não duplica
        }
      }

      await pb.collection(COLLECTION).create<LabelRecord>({
        owner: pb.authStore.record?.id,
        kind: 'history',
        payload_json: JSON.stringify({
          items,
          contentOptions,
          templateId,
          printedAt: new Date().toISOString(),
        }),
      })

      // Mantém apenas as 10 impressões mais recentes.
      const excess = history.length + 1 - 10
      for (let i = 0; i < excess; i++) {
        const victim = history[history.length - 1 - i]
        if (victim) await pb.collection(COLLECTION).delete(victim.id)
      }
    } catch (err) {
      console.error('Erro ao registrar histórico de impressão de etiquetas:', err)
    }
  },

  /** Lista as impressões do histórico (mais recentes primeiro), máx. 10. */
  async listHistory(): Promise<Array<{ id: string; payload: LabelHistoryPayload }>> {
    const records = await pb.collection(COLLECTION).getFullList<LabelRecord>({
      filter: `kind = 'history'`,
      sort: '-created',
    })
    const out: Array<{ id: string; payload: LabelHistoryPayload }> = []
    for (const rec of records) {
      const payload = parsePayload(rec.payload_json) as LabelHistoryPayload | null
      if (payload?.items) out.push({ id: rec.id, payload })
      if (out.length >= 10) break
    }
    return out
  },
}
