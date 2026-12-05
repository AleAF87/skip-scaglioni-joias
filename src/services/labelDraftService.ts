import pb from '@/lib/pocketbase/client'
import { productService } from '@/services/productService'
import { normalizeCodeForComparison } from '@/lib/barcodeBatchMatcher'
import type { Product } from '@/types'

/**
 * Salvamentos da geração de etiquetas — coleção `label_generation_records`
 * (PocketBase). v0.0.341: NOVO modelo de rascunhos — todas as listas salvas
 * guardam SOMENTE código do produto + quantidade, NA ORDEM DE EXIBIÇÃO da fila
 * (do topo para baixo), sem etiquetas em branco. Cada salvamento é UM registro
 * (um retrato da fila inteira), nunca um registro por item.
 *
 * kind = 'draft_list' → rascunho NOMEADO (título), máx. 5 por usuário. O dono
 *                       pode carregar e excluir; os demais só visualizar/carregar.
 * kind = 'auto_list'  → salvamento AUTOMÁTICO: criado quando entra um código
 *                       novo na fila; alteração de quantidade/removeção atualiza
 *                       o mais recente; mantém apenas as últimas 10 por usuário.
 * kind = 'history'    → impressão realizada (intocado — dedupe e cap de 10).
 * kind = 'draft'      → modelo antigo (um registro por item) — não é mais
 *                       gravado nem lido; registros antigos permanecem no banco.
 *
 * Regras da coleção: leitura livre para autenticados; escrita só do dono.
 * Carregar um retrato reproduz EXATAMENTE a fila de quem salvou — carregar
 * traz os dados ATUAIS dos produtos (resolvidos na hora pelo código).
 */

export interface DraftListEntry {
  /** Código do produto como exibido na fila (código, SKU ou código de barras). */
  code: string
  quantity: number
}

/** Conteúdo gravado em payload_json dos salvamentos de lista. */
export interface SavedListPayload {
  items: DraftListEntry[]
  savedAt: string
}

/** Um salvamento (nomeado ou automático) já com o payload interpretado. */
export interface SavedListRecord {
  id: string
  kind: 'draft_list' | 'auto_list'
  title: string
  ownerId: string
  ownerName: string
  updatedAt: string | null
  items: DraftListEntry[]
}

/** Um usuário que tem salvamentos (nível 1 do modal de carregamento). */
export interface SavedListOwnerSummary {
  ownerId: string
  ownerName: string
  updatedAt: string | null
  namedCount: number
  autoCount: number
}

export interface LabelHistoryPayload {
  items: Array<{ code: string; quantity: number; description?: string; fullName?: string }>
  contentOptions?: { showCode: boolean; showFullName: boolean; showSellingPrice: boolean }
  templateId?: string
  printedAt: string
}

/** Limite de rascunhos NOMEADOS por usuário. */
export const NAMED_DRAFT_LIMIT = 5
/** Limite de salvamentos automáticos por usuário (os mais antigos saem). */
export const AUTO_LIST_LIMIT = 10

interface LabelRecord {
  id: string
  kind: 'draft' | 'history' | 'draft_list' | 'auto_list'
  title?: string
  quantity?: number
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

/** Código em branco / sem código — NUNCA entra em nenhum salvamento. */
export function isBlankCode(code: string): boolean {
  const v = (code || '').trim()
  return !v || v === '(em branco)' || v === '(sem código)'
}

/** Normaliza uma fila para o formato salvo: só código + quantidade, SEM brancos. */
function sanitizeItems(raw: unknown): DraftListEntry[] {
  const payload = raw as SavedListPayload | null
  if (!payload || !Array.isArray(payload.items)) return []
  const out: DraftListEntry[] = []
  for (const it of payload.items) {
    const code = (it?.code ?? '').trim()
    if (isBlankCode(code)) continue
    const qty = Math.max(1, Math.floor(Number(it?.quantity) || 1))
    out.push({ code, quantity: qty })
  }
  return out
}

/** Nome exibível do usuário (nome → e-mail → 'usuário'). */
function userDisplayName(user?: { name?: string; email?: string } | null): string {
  if (user?.name?.trim()) return user.name.trim()
  if (user?.email?.trim()) return user.email.trim()
  return 'usuário'
}

function meId(): string {
  return pb.authStore.record?.id || ''
}

function recordToList(rec: LabelRecord, kind: 'draft_list' | 'auto_list'): SavedListRecord {
  return {
    id: rec.id,
    kind,
    title:
      kind === 'draft_list'
        ? (rec.title || '').trim() || 'Rascunho sem título'
        : 'Salvamento automático',
    ownerId: rec.owner || '',
    ownerName: userDisplayName(rec.expand?.owner),
    updatedAt: rec.updated || rec.created || null,
    items: sanitizeItems(parsePayload(rec.payload_json)),
  }
}

export const labelDraftService = {
  /**
   * Lista os usuários que têm salvamentos (nomeados e/ou automáticos) — nível 1
   * do modal de carregamento. Leitura liberada a todos autenticados.
   */
  async listOwners(): Promise<SavedListOwnerSummary[]> {
    const records = await pb.collection(COLLECTION).getFullList<LabelRecord>({
      // Sem `fields`: no PocketBase o filtro de campos descarta o expand.owner.
      filter: `kind = 'draft_list' || kind = 'auto_list'`,
      sort: '-updated,id',
      expand: 'owner',
    })
    const byOwner = new Map<
      string,
      { name: string; updatedAt: string; named: number; auto: number }
    >()
    for (const rec of records) {
      const key = rec.owner || 'sem-dono'
      const stamp = rec.updated || rec.created || ''
      const cur = byOwner.get(key)
      if (!cur) {
        byOwner.set(key, {
          name: userDisplayName(rec.expand?.owner),
          updatedAt: stamp,
          named: rec.kind === 'draft_list' ? 1 : 0,
          auto: rec.kind === 'auto_list' ? 1 : 0,
        })
      } else {
        if (stamp > cur.updatedAt) cur.updatedAt = stamp
        if (rec.kind === 'draft_list') cur.named += 1
        else cur.auto += 1
      }
    }
    return [...byOwner.entries()]
      .map(([ownerId, v]) => ({
        ownerId,
        ownerName: v.name,
        updatedAt: v.updatedAt || null,
        namedCount: v.named,
        autoCount: v.auto,
      }))
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
  },

  /**
   * Lista TODOS os salvamentos de UM usuário: rascunhos nomeados e as últimas
   * salvamentos automáticos, mais recentes primeiro (níveis 2/3 do modal).
   */
  async listSavedLists(ownerId: string): Promise<SavedListRecord[]> {
    if (!ownerId) return []
    const records = await pb.collection(COLLECTION).getFullList<LabelRecord>({
      filter: `(kind = 'draft_list' || kind = 'auto_list') && owner = '${ownerId}'`,
      sort: '-updated,id',
      expand: 'owner',
    })
    const lists: SavedListRecord[] = []
    for (const rec of records) {
      if (rec.kind !== 'draft_list' && rec.kind !== 'auto_list') continue
      lists.push(recordToList(rec, rec.kind))
    }
    // Nomeados primeiro (mais recentes primeiro), depois os automáticos.
    const named = lists.filter((l) => l.kind === 'draft_list')
    const autos = lists.filter((l) => l.kind === 'auto_list').slice(0, AUTO_LIST_LIMIT)
    return [...named, ...autos]
  },

  /**
   * Rascunhos NOMEADOS do usuário logado (mais recentes primeiro) — usado pelo
   * modal de salvar (mostra os existentes + limite de 5 e permite excluir).
   */
  async listMyNamedLists(): Promise<SavedListRecord[]> {
    return this.listSavedLists(meId()).then((all) => all.filter((l) => l.kind === 'draft_list'))
  },

  /**
   * Salva um rascunho NOMEADO (retrato da fila, sem etiquetas em branco).
   * Devolve { ok: false, reason: 'limit' } quando o usuário já tem 5 nomeados —
   * a UI informa o limite e permite excluir um existente para abrir espaço.
   */
  async saveNamedList(
    items: DraftListEntry[],
    title: string,
  ): Promise<{ ok: true; id: string } | { ok: false; reason: 'limit' | 'error' }> {
    try {
      const cleanTitle = (title || '').trim()
      if (!cleanTitle) return { ok: false, reason: 'error' }
      const mine = await pb.collection(COLLECTION).getFullList<LabelRecord>({
        filter: `kind = 'draft_list' && owner = '${meId()}'`,
        fields: 'id',
      })
      if (mine.length >= NAMED_DRAFT_LIMIT) return { ok: false, reason: 'limit' }
      const created = await pb.collection(COLLECTION).create<LabelRecord>({
        owner: meId(),
        kind: 'draft_list',
        title: cleanTitle.slice(0, 120),
        payload_json: JSON.stringify({
          items: sanitizeItems({ items }),
          savedAt: new Date().toISOString(),
        } satisfies SavedListPayload),
      })
      return { ok: true, id: created.id }
    } catch (err) {
      console.error('Erro ao salvar rascunho nomeado de etiquetas:', err)
      return { ok: false, reason: 'error' }
    }
  },

  /**
   * Salvamento AUTOMÁTICO NOVO — chamado quando entra um CÓDIGO NOVO na fila:
   * grava um retrato da fila inteira naquele momento e mantém apenas as 10
   * listas automáticas mais recentes do usuário (a mais antiga sai).
   */
  async saveAutoList(items: DraftListEntry[]): Promise<void> {
    try {
      const clean = sanitizeItems({ items })
      if (clean.length === 0) return
      await pb.collection(COLLECTION).create<LabelRecord>({
        owner: meId(),
        kind: 'auto_list',
        payload_json: JSON.stringify({
          items: clean,
          savedAt: new Date().toISOString(),
        } satisfies SavedListPayload),
      })
      // Mantém apenas as 10 automáticas mais recentes (minhas).
      const mine = await pb.collection(COLLECTION).getFullList<LabelRecord>({
        filter: `kind = 'auto_list' && owner = '${meId()}'`,
        sort: '-created,id',
        fields: 'id',
      })
      const excess = mine.length - AUTO_LIST_LIMIT
      for (let i = 0; i < excess; i++) {
        const victim = mine[mine.length - 1 - i]
        if (!victim) continue
        try {
          await pb.collection(COLLECTION).delete(victim.id)
        } catch (err) {
          if (!isForbidden(err)) throw err
        }
      }
    } catch (err) {
      console.error('Erro no salvamento automático da fila de etiquetas:', err)
    }
  },

  /**
   * Atualiza o salvamento automático mais RECENTE do usuário logado com um
   * novo retrato da fila — usado em alteração de quantidade e remoção (mesmo
   * que o código afetado esteja num salvamento mais antigo). Se o usuário
   * ainda não tem automático nenhum (ex.: assumiu a fila carregando a de
   * outro), cria um.
   */
  async updateLatestAutoList(items: DraftListEntry[]): Promise<void> {
    try {
      const clean = sanitizeItems({ items })
      if (clean.length === 0) return
      const mine = await pb.collection(COLLECTION).getFullList<LabelRecord>({
        filter: `kind = 'auto_list' && owner = '${meId()}'`,
        sort: '-updated,id',
        fields: 'id',
      })
      const latest = mine[0]
      const payload = JSON.stringify({
        items: clean,
        savedAt: new Date().toISOString(),
      } satisfies SavedListPayload)
      if (latest) {
        await pb.collection(COLLECTION).update(latest.id, { payload_json: payload })
        return
      }
      await pb.collection(COLLECTION).create<LabelRecord>({
        owner: meId(),
        kind: 'auto_list',
        payload_json: payload,
      })
    } catch (err) {
      console.error('Erro ao atualizar o salvamento automático de etiquetas:', err)
    }
  },

  /** Busca UM salvamento pelo id (para carregar). */
  async loadList(id: string): Promise<SavedListRecord | null> {
    try {
      const rec = await pb.collection(COLLECTION).getOne<LabelRecord>(id, { expand: 'owner' })
      if (rec.kind !== 'draft_list' && rec.kind !== 'auto_list') return null
      return recordToList(rec, rec.kind)
    } catch (err) {
      console.error('Erro ao carregar lista salva de etiquetas:', err)
      return null
    }
  },

  /**
   * Exclui um salvamento. Só o dono consegue (403 nos demais) — devolve true
   * quando excluiu de fato.
   */
  async deleteList(id: string): Promise<boolean> {
    try {
      await pb.collection(COLLECTION).delete(id)
      return true
    } catch (err) {
      if (!isForbidden(err)) throw err
      return false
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
        owner: meId(),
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
   * Resolve UM item salvo de volta ao produto ATUAL da fila: tenta pelos
   * códigos registrados com a tolerância da busca (zeros à esquerda,
   * maiúsculas/minúsculas e espaços). Devolve null quando o produto não é
   * mais encontrado (excluído, código trocado) — a carga o ignora com aviso.
   */
  async resolveHistoryProduct(item: { code: string }): Promise<Product | null> {
    const code = (item.code || '').trim()
    if (isBlankCode(code)) return null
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
