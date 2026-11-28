import pb from '@/lib/pocketbase/client'
import { productService } from '@/services/productService'
import { normalizeCodeForComparison } from '@/lib/barcodeBatchMatcher'
import type { Product } from '@/types'

/**
 * Rascunho da geração de etiquetas + histórico de impressões — persistência no
 * PocketBase, no mesmo modelo da maleta (reseller_delivery_drafts /
 * deliveryDraftService): um registro por item, salvo automaticamente (sem botão).
 * Coleção `label_generation_records` (migrações 20261128120001 e 20261128120002).
 *
 * kind = 'draft'   → item da fila atual (payload_json = snapshot do produto).
 * kind = 'history' → impressão realizada (payload_json = { items, contentOptions,
 *                    templateId, printedAt }). Máx. 10 registros; não grava quando
 *                    a lista de produtos+quantidades é idêntica à última impressão.
 *
 * v0.0.308 — rascunho carregado SÓ por botão:
 *  - A lista NÃO carrega sozinha ao abrir a página (evita conflito quando duas
 *    pessoas usam a página ao mesmo tempo). Carregar é uma ação do botão
 *    'Carregar rascunho', que mostra de quem é (nome + data da última gravação).
 *  - Qualquer usuário pode assumir o rascunho: a partir daí, os itens que ele
 *    incluir/alterar vão com owner = ID DELE — o rascunho do operador original
 *    continua intacto (leitura liberada, escrita só do dono).
 *
 * v0.0.310 — rascunhos POR OPERADOR:
 *  - 'Carregar rascunho' abre uma SELEÇÃO listando cada operador com rascunho
 *    (nome do dono, data/hora do último salvamento e nº de itens). Clicar
 *    carrega aquele rascunho (listDraftByOwner). Assumir o de outro NÃO apaga
 *    o dele: novas alterações gravam com owner = usuário logado.
 *  - draftOwners lista os rascunhos existentes (um por dono).
 */

export interface LabelDraftItem {
  id: string // id do registro do rascunho no PocketBase
  /** Snapshot do produto na hora da inclusão (como o product_json da maleta). */
  product_json: unknown
  quantity: number
  added_seq: number
  /** Nome de quem incluiu o item (owner expandido) — informativo. */
  ownerName?: string
  /** true = registro de OUTRO usuário: editar/apagar falha (403) e vira cópia própria. */
  ownedByOther: boolean
}

export interface LabelHistoryPayload {
  items: Array<{ code: string; quantity: number; description?: string; fullName?: string }>
  contentOptions?: { showCode: boolean; showFullName: boolean; showSellingPrice: boolean }
  templateId?: string
  printedAt: string
}

/** Metadados do rascunho (de quem é e quando foi salvo pela última vez). */
export interface DraftInfo {
  ownerName: string
  updatedAt: string | null
}

/** Um rascunho na seleção do botão 'Carregar rascunho' (um por operador). */
export interface DraftOwnerSummary {
  ownerId: string
  ownerName: string
  updatedAt: string | null
  itemCount: number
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
  updated?: string
  owner?: string
  expand?: { owner?: { name?: string; email?: string } }
}

const COLLECTION = 'label_generation_records'

/** 403 do PocketBase (regra de acesso: só o dono escreve). */
function isForbidden(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status
  return status === 403
}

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

/** Nome exibível do usuário (nome → e-mail → 'usuário'). */
function userDisplayName(user?: { name?: string; email?: string } | null): string {
  if (user?.name?.trim()) return user.name.trim()
  if (user?.email?.trim()) return user.email.trim()
  return 'usuário'
}

export const labelDraftService = {
  /**
   * Lista os rascunhos existentes, UM POR OPERADOR (dono): nome, data/hora do
   * último salvamento e nº de itens — para a seleção do botão 'Carregar
   * rascunho'. Leitura liberada a todos autenticados (regra da coleção).
   */
  async draftOwners(): Promise<DraftOwnerSummary[]> {
    // Sem `fields`: no PocketBase o filtro de campos descarta o expand.owner
    // (mesma causa do bug corrigido na v0.0.308 em getDraftInfo).
    const records = await pb.collection(COLLECTION).getFullList<LabelRecord>({
      filter: `kind = 'draft'`,
      sort: '-updated,id',
      expand: 'owner',
    })
    const byOwner = new Map<string, { name: string; updatedAt: string; count: number }>()
    for (const rec of records) {
      const key = rec.owner || 'sem-dono'
      const stamp = rec.updated || rec.created || ''
      const cur = byOwner.get(key)
      if (!cur) {
        byOwner.set(key, {
          name: userDisplayName(rec.expand?.owner),
          updatedAt: stamp,
          count: 1,
        })
      } else {
        if (stamp > cur.updatedAt) cur.updatedAt = stamp
        cur.count += 1
      }
    }
    return [...byOwner.entries()]
      .map(([ownerId, v]) => ({
        ownerId,
        ownerName: v.name,
        updatedAt: v.updatedAt || null,
        itemCount: v.count,
      }))
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
  },

  /**
   * Carrega TODA a fila de rascunho (ordem de inclusão) — chamado APENAS pelo
   * botão 'Carregar rascunho'. Troca a fila atual por essa (assume o rascunho).
   */
  async listDraft(): Promise<LabelDraftItem[]> {
    const records = await pb.collection(COLLECTION).getFullList<LabelRecord>({
      filter: `kind = 'draft'`,
      sort: 'added_seq,id',
      expand: 'owner',
    })
    const me = pb.authStore.record?.id || ''
    // Dedupe por produto: quando outro usuário assumiu e editou a quantidade,
    // existe o registro ORIGINAL (do primeiro operador) e a CÓPIA (dono atual).
    // Mantém só a cópia mais recente — a fila nunca duplica o mesmo produto.
    const kept = new Map<string, LabelRecord>()
    for (const rec of records) {
      const key = rec.product_id || rec.id
      const cur = kept.get(key)
      if (!cur || (rec.updated || rec.created || '') > (cur.updated || cur.created || '')) {
        kept.set(key, rec)
      }
    }
    const ordered = [...kept.values()].sort((a, b) => {
      const sa = Number(a.added_seq) || 0
      const sb = Number(b.added_seq) || 0
      if (sa !== sb) return sa - sb
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
    const items: LabelDraftItem[] = []
    for (const rec of ordered) {
      const payload = parsePayload(rec.payload_json)
      if (!payload) continue
      items.push({
        id: rec.id,
        product_json: payload,
        quantity: Math.max(1, Math.floor(Number(rec.quantity) || 1)),
        added_seq: Number(rec.added_seq) || 0,
        ownerName: userDisplayName(rec.expand?.owner),
        ownedByOther: Boolean(me) && rec.owner !== me,
      })
    }
    return items
  },

  /**
   * Carrega o rascunho de UM operador específico (dono) — usado pela seleção
   * do botão 'Carregar rascunho' (um rascunho por operador). Assumir o
   * rascunho de outro NÃO apaga o dele: a partir daí as alterações do usuário
   * atual gravam com owner = ID DELE (itens novos/cópias).
   */
  async listDraftByOwner(ownerId: string): Promise<LabelDraftItem[]> {
    if (!ownerId) return []
    const records = await pb.collection(COLLECTION).getFullList<LabelRecord>({
      filter: `kind = 'draft' && owner = '${ownerId}'`,
      sort: 'added_seq,id',
      expand: 'owner',
    })
    const me = pb.authStore.record?.id || ''
    // Mesmo dedupe por produto do listDraft: uma cópia (dono atual) nunca
    // duplica o registro ORIGINAL do produto no mesmo rascunho.
    const kept = new Map<string, LabelRecord>()
    for (const rec of records) {
      const key = rec.product_id || rec.id
      const cur = kept.get(key)
      if (!cur || (rec.updated || rec.created || '') > (cur.updated || cur.created || '')) {
        kept.set(key, rec)
      }
    }
    const ordered = [...kept.values()].sort((a, b) => {
      const sa = Number(a.added_seq) || 0
      const sb = Number(b.added_seq) || 0
      if (sa !== sb) return sa - sb
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
    const items: LabelDraftItem[] = []
    for (const rec of ordered) {
      const payload = parsePayload(rec.payload_json)
      if (!payload) continue
      items.push({
        id: rec.id,
        product_json: payload,
        quantity: Math.max(1, Math.floor(Number(rec.quantity) || 1)),
        added_seq: Number(rec.added_seq) || 0,
        ownerName: userDisplayName(rec.expand?.owner),
        ownedByOther: Boolean(me) && rec.owner !== me,
      })
    }
    return items
  },

  /** Adiciona um item ao rascunho (owner = usuário logado, SEMPRE). */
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

  /**
   * Grava a quantidade do item no rascunho (owner = usuário logado). Se o
   * registro é de OUTRO usuário (403 na update), grava uma CÓPIA com owner do
   * usuário atual e devolve o novo id — o registro original permanece intacto
   * (o rascunho do operador original nunca é apagado).
   */
  async updateDraftQuantity(draftId: string, quantity: number): Promise<string | null> {
    try {
      await pb.collection(COLLECTION).update(draftId, { quantity })
      return draftId
    } catch (err) {
      if (!isForbidden(err)) throw err
      const src = await pb.collection(COLLECTION).getOne<LabelRecord>(draftId)
      const copy = await pb.collection(COLLECTION).create<LabelRecord>({
        owner: pb.authStore.record?.id,
        kind: 'draft',
        product_id: src.product_id,
        quantity,
        added_seq: src.added_seq,
        payload_json: JSON.stringify(parsePayload(src.payload_json)),
      })
      return copy.id
    }
  },

  /**
   * Apaga o item do rascunho (owner = usuário logado). Se o registro é de
   * OUTRO usuário (403 no delete), apenas marca — a remoção dele aparece como
   * cópia própria com quantity 0? NÃO: o item fica APENAS na fila local da
   * pessoa; o registro original (do operador original) permanece intacto.
   * Devolve true quando apagou de fato.
   */
  async removeDraftItem(draftId: string): Promise<boolean> {
    try {
      await pb.collection(COLLECTION).delete(draftId)
      return true
    } catch (err) {
      if (!isForbidden(err)) throw err
      return false // registro de outro usuário — permanece no PocketBase
    }
  },

  /** Limpa TODA a fila de rascunho (fila zerada / troca de gabarito etc.). */
  async clearDraft(): Promise<void> {
    const records = await pb.collection(COLLECTION).getFullList<LabelRecord>({
      filter: `kind = 'draft'`,
      fields: 'id,owner',
    })
    for (const rec of records) {
      if (rec.owner && rec.owner !== pb.authStore.record?.id) continue // não é dele
      try {
        await pb.collection(COLLECTION).delete(rec.id)
      } catch {
        /* 403 — registro de outro usuário: não é dele, segue */
      }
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

  /**
   * Resolve UM item do histórico de volta ao produto da fila (para o botão
   * 'Recarregar'): tenta pelo product_id do rascunho original e, na falta,
   * pelos códigos registrados na impressão (mesma tolerância da busca:
   * zeros à esquerda, maiúsculas/minúsculas e espaços). Devolve null quando
   * o produto não é mais encontrado (excluído, código trocado).
   */
  async resolveHistoryProduct(item: { code: string }): Promise<Product | null> {
    const code = (item.code || '').trim()
    if (!code || code === '(em branco)' || code === '(sem código)') return null
    const norm = normalizeCodeForComparison(code)
    if (!norm) return null
    const strip = (v: string) => v.replace(/\s+/g, ' ').trim().toLowerCase()
    const digits = norm.replace(/\D/g, '')

    const candidates = [code, norm]
    if (digits && digits !== norm) candidates.push(digits, String(parseInt(digits, 10)))
    const seen = new Set<string>()
    for (const raw of candidates) {
      const v = strip(raw)
      if (!v || seen.has(v)) continue
      seen.add(v)
      try {
        const res = await productService.getProducts({ search: v, perPage: 1, sort: '-created' })
        const hit = res.items.find((p) => {
          const hay = [
            p.code,
            p.codigo_barras,
            p.codigo_barras_tecson,
            p.sku_novo,
            p.sku_scaglioni,
            p.sku_interno,
            p.codigo_produto_tecson,
            p.nome_produto,
            p.description,
          ]
            .filter(Boolean)
            .map(strip)
          return hay.some((h) => h === v)
        })
        if (hit) return hit
      } catch (err) {
        console.error('Erro ao resolver item do histórico de etiquetas:', err)
      }
    }
    return null
  },
}
