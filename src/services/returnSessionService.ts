/**
 * Serviço da sessão de devolução (v0.0.414) — substitui o localStorage.
 *
 * A sessão é COMPARTILHADA: uma linha `open` por revendedora em
 * return_sessions, carregada por qualquer usuário que abrir a página.
 * Autosave com debounce (rajada do leitor USB agrupada após a pausa).
 *
 * O log de eventos é escrito pelo BACKEND nas rotas de sessão
 * (pocketbase/hooks/reseller_session_routes.js) — o frontend nunca grava em
 * return_event_log diretamente (createRule null).
 */
import pb from '@/lib/pocketbase/client'
import type { DevolutionRow, DevolutionBucket } from '@/lib/resellerDevolution'
import { devolutionRowKey } from '@/lib/resellerDevolution'
import type { ReturnSession, ReturnEventLog } from '@/types'

export type SessionStatus = 'open' | 'finalized'

export interface LoadSessionResult {
  session: ReturnSession | null
  rows: DevolutionRow[]
  /** Outro usuário mexeu recentemente (não-bloqueante): nome + data/hora. */
  lastTouch: { name: string; at: string } | null
}

const OTHER_TOUCH_WINDOW_MS = 30 * 60 * 1000 // aviso: outro usuário mexeu há < 30 min

function rowsFromSessionPieces(pieces: unknown): DevolutionRow[] {
  if (!Array.isArray(pieces)) return []
  const rows: DevolutionRow[] = []
  for (const raw of pieces) {
    if (!raw || typeof raw !== 'object') continue
    const p = raw as Record<string, unknown>
    const productId = String(p.product_id || '')
    if (!productId) continue
    const bucket = String(p.bucket || 'maleta') as DevolutionBucket
    const qty = Math.max(0, parseInt(String(p.qty ?? p.quantity ?? 0), 10) || 0)
    rows.push({
      product_id: productId,
      code: String(p.code || ''),
      description: String(p.description || ''),
      variacao: (p.variacao as string) || null,
      variation_sku: (p.variation_sku as string) || null,
      qty,
      unit_price: Number(p.unit_price ?? p.selling_price ?? 0) || 0,
      scaglioni_due: Number(p.scaglioni_due ?? 0) || 0,
      bucket,
      pending_charge: p.pending_charge !== false,
      photo: (p.photo as string) || null,
    } as DevolutionRow)
  }
  return rows
}

export function rowsToSessionPieces(rows: DevolutionRow[]): Array<Record<string, unknown>> {
  return rows.map((r) => ({
    product_id: r.product_id,
    code: r.code,
    description: r.description,
    variacao: r.variacao || null,
    variation_sku: r.variation_sku || null,
    qty: r.qty,
    bucket: r.bucket,
    unit_price: r.unit_price,
    scaglioni_due: r.scaglioni_due ?? 0,
    pending_charge: r.pending_charge !== false,
    photo: r.photo || null,
  }))
}

export const returnSessionService = {
  /** Carrega a sessão em andamento da revendedora (qualquer usuário vê a mesma). */
  async loadOpenSession(resellerId: string): Promise<LoadSessionResult> {
    const res = await pb.collection('return_sessions').getList(1, 1, {
      filter: `reseller="${resellerId}" && status="open"`,
      sort: '-updated',
      expand: 'updated_by,opened_by',
    })
    const session = res.items[0] || null
    if (!session) return { session: null, rows: [], lastTouch: null }

    const rows = rowsFromSessionPieces(session.pieces)
    let lastTouch: LoadSessionResult['lastTouch'] = null
    const updaterId =
      typeof session.updated_by === 'string' ? session.updated_by : session.updated_by?.id
    const updaterName =
      session.updated_by_name ||
      (session.expand?.updated_by as { name?: string } | undefined)?.name ||
      ''
    const mine = pb.authStore.record?.id === updaterId
    if (updaterName && !mine && updaterId) {
      const age = Date.now() - new Date(session.updated || session.created).getTime()
      if (age >= 0 && age < OTHER_TOUCH_WINDOW_MS) {
        lastTouch = { name: updaterName, at: session.updated || session.created }
      }
    }
    return { session, rows, lastTouch }
  },

  /** Cria (ou reusa) a sessão aberta da revendedora com as posições iniciais. */
  async ensureSession(input: {
    resellerId: string
    deliveryId?: string | null
    deliveryCode?: string | null
    rows: DevolutionRow[]
  }): Promise<ReturnSession> {
    const me = pb.authStore.record
    const existing = await pb
      .collection('return_sessions')
      .getList(1, 1, { filter: `reseller="${input.resellerId}" && status="open"` })
      .then((r) => r.items[0] || null)
    if (existing) return existing as ReturnSession
    return pb.collection('return_sessions').create({
      reseller: input.resellerId,
      status: 'open',
      pieces: rowsToSessionPieces(input.rows),
      delivery_ref: input.deliveryId || '',
      delivery_code: input.deliveryCode || '',
      opened_by: me?.id || '',
      updated_by: me?.id || '',
      opened_by_name: me?.name || '',
      updated_by_name: me?.name || '',
      reopened: false,
    }) as Promise<ReturnSession>
  },

  /** Autosave (debounce feito pelo chamador). NÃO grava no log de eventos. */
  async autosave(sessionId: string, rows: DevolutionRow[], opts?: { reopened?: boolean }) {
    const me = pb.authStore.record
    return pb.collection('return_sessions').update(sessionId, {
      pieces: rowsToSessionPieces(rows),
      updated_by: me?.id || '',
      updated_by_name: me?.name || '',
      ...(opts?.reopened ? { reopened: true } : {}),
    })
  },

  /** Grava um evento de peça no histórico (rota backend — servidor data/hora). */
  async logEvent(input: {
    sessionId: string
    resellerId: string
    action: string
    row: Pick<DevolutionRow, 'product_id' | 'code' | 'description'> & {
      qty?: number
      unit_price?: number
    }
    fromBucket?: DevolutionBucket | null
    toBucket?: DevolutionBucket | null
    afterReopen?: boolean
    detail?: string
  }): Promise<void> {
    try {
      await pb.send('/backend/v1/return-session/log-event', {
        method: 'POST',
        body: JSON.stringify({
          session_id: input.sessionId,
          reseller_id: input.resellerId,
          action: input.action,
          product_id: input.row.product_id,
          product_code: input.row.code,
          product_name: input.row.description,
          from_bucket: input.fromBucket || '',
          to_bucket: input.toBucket || '',
          after_reopen: !!input.afterReopen,
          detail: input.detail || '',
        }),
      })
    } catch {
      /* log de histórico nunca bloqueia a operação do usuário */
    }
  },

  /** Carrega o histórico da sessão, em ordem cronológica (mais antigo primeiro). */
  async loadEventLog(sessionId: string): Promise<ReturnEventLog[]> {
    const res = await pb.collection('return_event_log').getFullList({
      filter: `session="${sessionId}"`,
      sort: 'created',
    })
    return res as ReturnEventLog[]
  },

  /** Finaliza a devolução: processa o retorno no estoque (rota transacional). */
  async finalize(input: { sessionId: string; resellerId: string }): Promise<void> {
    await pb.send('/backend/v1/return-session/finalize', {
      method: 'POST',
      body: JSON.stringify({ session_id: input.sessionId, reseller_id: input.resellerId }),
    })
  },

  /** Reabre acerto finalizado (somente admin/superadmin; rota backend valida). */
  async reopen(input: { resellerId: string }): Promise<ReturnSession> {
    return pb.send('/backend/v1/return-session/reopen', {
      method: 'POST',
      body: JSON.stringify({ reseller_id: input.resellerId }),
    }) as Promise<ReturnSession>
  },

  /** Utilitário: chave de linha (mesma do DevolutionTable). */
  rowKey: devolutionRowKey,
}
