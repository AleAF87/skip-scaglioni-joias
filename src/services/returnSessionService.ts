import pb from '@/lib/pocketbase/client'
import type { DevolutionBucket, DevolutionRow } from '@/components/resellers/DevolucaoTables'

/**
 * Sessão de devolução por revendedora (v0.0.414).
 * O estado da conferência vive no banco (coleção return_sessions), compartilhado
 * entre usuários/dispositivos; cada ação de peça vira um evento em
 * return_event_log com data/hora DO SERVIDOR e autor. A escrita passa SEMPRE
 * pelas rotas do hook return_sessions.js (as coleções são só list/view no cliente).
 */

export type SessionStatus = 'open' | 'finalized'

export interface SessionPiece extends DevolutionRow {
  bucket: DevolutionBucket
}

export interface ReturnSessionRecord {
  id: string
  status: SessionStatus
  pieces: SessionPiece[]
  delivery_ref: string
  delivery_code: string
  return_ref: string
  reopened: boolean
  opened_by_name: string
  updated_by_name: string
  created: string
  updated: string
}

export interface ReturnEventRecord {
  id: string
  action: string
  product_id: string
  product_code: string
  product_name: string
  from_bucket: string
  to_bucket: string
  actor_name: string
  detail: string
  after_reopen: boolean
  created: string
}

export interface SettlementSummary {
  id: string
  code: string
  created: string
  total_returned_qty: number
  total_pending_qty: number
  total_sold_qty: number
  total_financial_due: number
  total_paid: number
  balance_due: number
  financial_status: string
  delivery_code: string
}

export interface LoadSessionResult {
  session: ReturnSessionRecord | null
  events: ReturnEventRecord[]
  settlements: SettlementSummary[]
}

export type DevolutionBuckets = Record<DevolutionBucket, DevolutionRow[]>

export const SESSION_EVENT_ACTION_LABEL: Record<string, string> = {
  start: 'Sessão iniciada',
  move: 'Peça movimentada',
  charge: 'Cobrança alterada',
  finalize: 'Acerto finalizado',
  reopen: 'Acerto reaberto',
}

function parsePieces(raw: unknown): SessionPiece[] {
  if (typeof raw !== 'string' || !raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as SessionPiece[]) : []
  } catch {
    return []
  }
}

const BUCKETS: DevolutionBucket[] = ['bag', 'devolvidos', 'vendidas', 'extraviado']

export function pieceKeyOf(row: { key?: string; productId: string; variationId?: string }): string {
  if (row.key) return row.key
  return row.productId + '|' + (row.variationId || '')
}

export function rowsToSessionPieces(buckets: DevolutionBuckets): SessionPiece[] {
  const pieces: SessionPiece[] = []
  for (const bucket of BUCKETS) {
    for (const row of buckets[bucket] || []) {
      pieces.push({ ...row, bucket })
    }
  }
  return pieces
}

export function sessionPiecesToBuckets(pieces: SessionPiece[]): DevolutionBuckets {
  const buckets: DevolutionBuckets = { bag: [], devolvidos: [], vendidas: [], extraviado: [] }
  for (const piece of pieces) {
    const bucket = BUCKETS.includes(piece.bucket) ? piece.bucket : 'bag'
    buckets[bucket].push(piece)
  }
  return buckets
}

/**
 * Combina as linhas recém-calculadas (estoque/vendas atuais) com as posições
 * salvas na sessão: peças que a sessão posicionou em outro bucket migram para
 * ele; peças da sessão sem correspondência atual (ex.: reabertura de acerto)
 * aparecem na posição salva.
 */
export function applySessionToRows(
  computed: DevolutionBuckets,
  pieces: SessionPiece[],
): DevolutionBuckets {
  const result: DevolutionBuckets = { bag: [], devolvidos: [], vendidas: [], extraviado: [] }
  const byKey = new Map<string, SessionPiece>()
  for (const piece of pieces) byKey.set(pieceKeyOf(piece), piece)
  const consumed = new Set<string>()

  for (const bucket of BUCKETS) {
    for (const row of computed[bucket] || []) {
      const piece = byKey.get(pieceKeyOf(row))
      if (piece) {
        consumed.add(pieceKeyOf(piece))
        result[piece.bucket].push({ ...row, charged: piece.charged })
      } else {
        result[bucket].push(row)
      }
    }
  }

  const computedKeys = new Set<string>()
  for (const bucket of BUCKETS) {
    for (const row of computed[bucket] || []) computedKeys.add(pieceKeyOf(row))
  }
  for (const piece of pieces) {
    const key = pieceKeyOf(piece)
    if (consumed.has(key) || computedKeys.has(key)) continue
    const bucket = BUCKETS.includes(piece.bucket) ? piece.bucket : 'bag'
    const row: DevolutionRow = { ...piece }
    delete (row as Partial<SessionPiece>).bucket
    result[bucket].push(row)
  }
  return result
}

function normalizeSession(
  payload: Record<string, unknown> | null | undefined,
): ReturnSessionRecord | null {
  if (!payload) return null
  return {
    id: String(payload.id || ''),
    status: (payload.status === 'finalized' ? 'finalized' : 'open') as SessionStatus,
    pieces: parsePieces(payload.pieces),
    delivery_ref: String(payload.delivery_ref || ''),
    delivery_code: String(payload.delivery_code || ''),
    return_ref: String(payload.return_ref || ''),
    reopened: !!payload.reopened,
    opened_by_name: String(payload.opened_by_name || ''),
    updated_by_name: String(payload.updated_by_name || ''),
    created: String(payload.created || ''),
    updated: String(payload.updated || ''),
  }
}

function normalizeEvent(ev: Record<string, unknown>): ReturnEventRecord {
  return {
    id: String(ev.id || ''),
    action: String(ev.action || ''),
    product_id: String(ev.product_id || ''),
    product_code: String(ev.product_code || ''),
    product_name: String(ev.product_name || ''),
    from_bucket: String(ev.from_bucket || ''),
    to_bucket: String(ev.to_bucket || ''),
    actor_name: String(ev.actor_name || ''),
    detail: String(ev.detail || ''),
    after_reopen: !!ev.after_reopen,
    created: String(ev.created || ''),
  }
}

export const returnSessionService = {
  /** Carrega a sessão aberta da revendedora (qualquer usuário vê a mesma). */
  load(resellerId: string): Promise<LoadSessionResult> {
    return pb
      .send<{
        session: Record<string, unknown> | null
        events: Record<string, unknown>[]
        settlements: Record<string, unknown>[]
      }>('/backend/v1/return-session/load', { method: 'POST', body: { reseller_id: resellerId } })
      .then((res) => ({
        session: normalizeSession(res?.session),
        events: (res?.events || []).map(normalizeEvent),
        settlements: (res?.settlements || []).map(
          (s): SettlementSummary => ({
            id: String(s.id || ''),
            code: String(s.code || ''),
            created: String(s.created || ''),
            total_returned_qty: Number(s.total_returned_qty || 0),
            total_pending_qty: Number(s.total_pending_qty || 0),
            total_sold_qty: Number(s.total_sold_qty || 0),
            total_financial_due: Number(s.total_financial_due || 0),
            total_paid: Number(s.total_paid || 0),
            balance_due: Number(s.balance_due || 0),
            financial_status: String(s.financial_status || ''),
            delivery_code: String(s.delivery_code || ''),
          }),
        ),
      }))
  },

  /** Autosave das posições (debounce feito no chamador, ~800ms pós-rajada). */
  save(input: {
    resellerId: string
    pieces: SessionPiece[]
    deliveryId?: string
    deliveryCode?: string
  }): Promise<ReturnSessionRecord | null> {
    return pb
      .send<{ session: Record<string, unknown> }>('/backend/v1/return-session/upsert', {
        method: 'POST',
        body: {
          reseller_id: input.resellerId,
          pieces: input.pieces,
          delivery_ref: input.deliveryId || '',
          delivery_code: input.deliveryCode || '',
        },
      })
      .then((res) => normalizeSession(res?.session))
  },

  /** Um evento por ação do usuário (data/hora e autor sempre do servidor). */
  logEvent(input: {
    resellerId: string
    action: string
    productId?: string
    productCode?: string
    productName?: string
    fromBucket?: string
    toBucket?: string
    detail?: string
    afterReopen?: boolean
  }): Promise<void> {
    return pb
      .send('/backend/v1/return-session/log', {
        method: 'POST',
        body: {
          reseller_id: input.resellerId,
          action: input.action,
          product_id: input.productId || '',
          product_code: input.productCode || '',
          product_name: input.productName || '',
          from_bucket: input.fromBucket || '',
          to_bucket: input.toBucket || '',
          detail: input.detail || '',
          after_reopen: !!input.afterReopen,
        },
      })
      .then(() => undefined)
  },

  /** Importa o rascunho do localStorage deste dispositivo para o banco. */
  importLocal(input: { resellerId: string; pieces: SessionPiece[] }): Promise<boolean> {
    return pb
      .send<{ session: { imported: boolean } | null }>('/backend/v1/return-session/import-local', {
        method: 'POST',
        body: { reseller_id: input.resellerId, pieces: input.pieces },
      })
      .then((res) => !!res?.session?.imported)
  },

  /** Marca a sessão como finalizada e a vincula ao acerto (reseller_returns). */
  finalize(input: { resellerId: string; returnId: string; summary?: string }): Promise<void> {
    return pb
      .send('/backend/v1/return-session/finalize', {
        method: 'POST',
        body: {
          reseller_id: input.resellerId,
          return_ref: input.returnId,
          summary: input.summary || '',
        },
      })
      .then(() => undefined)
  },

  /** Lista TODOS os acertos da revendedora (inclui quitados) — Bloco C2. */
  listByReseller(resellerId: string): Promise<SettlementSummary[]> {
    return pb
      .send<{ settlements: Record<string, unknown>[] | null }>(
        '/backend/v1/return-session/by-reseller-list',
        { method: 'POST', body: { reseller_id: resellerId } },
      )
      .then((res) =>
        (res?.settlements || []).map(
          (s): SettlementSummary => ({
            id: String(s.id || ''),
            code: String(s.code || ''),
            created: String(s.created || ''),
            total_returned_qty: Number(s.total_returned_qty || 0),
            total_pending_qty: Number(s.total_pending_qty || 0),
            total_sold_qty: Number(s.total_sold_qty || 0),
            total_financial_due: Number(s.total_financial_due || 0),
            total_paid: Number(s.total_paid || 0),
            balance_due: Number(s.balance_due || 0),
            financial_status: String(s.financial_status || ''),
            delivery_code: String(s.delivery_code || ''),
          }),
        ),
      )
  },

  /** Reabre um acerto finalizado (admin/superadmin): cria sessão 'open'. */
  reopen(input: {
    returnId: string
    pieces?: SessionPiece[]
  }): Promise<ReturnSessionRecord | null> {
    return pb
      .send<{ session: Record<string, unknown> | null }>('/backend/v1/return-session/reopen', {
        method: 'POST',
        body: { return_id: input.returnId, pieces: JSON.stringify(input.pieces || []) },
      })
      .then((res) => normalizeSession(res?.session))
  },
}
