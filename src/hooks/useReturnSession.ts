/**
 * Sessão de devolução no banco (Bloco B, v0.0.416) — cola entre a página de
 * devolução e o returnSessionService.
 *
 * - Carregar a sessão aberta da revendedora (qualquer usuário vê a mesma) e
 *   expor as pieces para aplicar sobre as rows (applySessionToRows);
 * - Autosave com debounce ~800ms APÓS a pausa da rajada do leitor USB (o app
 *   processa a leitura por burst ~175ms — o autosave nunca atrapalha o leitor);
 * - Registrar cada alteração de peça como evento (rota log) com data/hora e
 *   autor DO SERVIDOR, e expor o histórico para exibição;
 * - Aviso não-bloqueante quando a sessão foi aberta por outro usuário;
 * - Primeira abertura: importar o rascunho do localStorage (rota import-local,
 *   que só importa se não houver sessão open no banco) e limpar o rascunho.
 *
 * JSVM: nada aqui roda no servidor — hook 100% frontend.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { returnSessionService, rowsToSessionPieces } from '@/services/returnSessionService'
import type {
  LoadSessionResult,
  ReturnEventRecord,
  ReturnSessionRecord,
  SessionPiece,
} from '@/services/returnSessionService'
import type { DevolutionBucket } from '@/components/resellers/DevolucaoTables'
import type { DevolutionRows } from '@/lib/resellerDevolution'

/**
 * Espelho local do rascunho da devolução em localStorage
 * (`devolucao-rascunho:<resellerId>`): gravado a cada autosave como backup do
 * dispositivo e importado na primeira abertura (rota import-local, que só
 * importa quando NÃO há sessão open no banco). Limpo após a importação e ao
 * finalizar o acerto.
 */
const LEGACY_DRAFT_PREFIX = 'devolucao-rascunho:'

interface LegacyDraftShape {
  pieces?: unknown[]
  updated_at?: string
}

function readLegacyDraft(resellerId: string): SessionPiece[] {
  try {
    const raw = localStorage.getItem(LEGACY_DRAFT_PREFIX + resellerId)
    if (!raw) return []
    const parsed = JSON.parse(raw) as LegacyDraftShape
    const pieces = Array.isArray(parsed?.pieces) ? parsed.pieces : []
    return pieces.filter(
      (p): p is SessionPiece =>
        !!p &&
        typeof (p as { productId?: unknown }).productId === 'string' &&
        typeof (p as { bucket?: unknown }).bucket === 'string',
    )
  } catch {
    return []
  }
}

function writeLocalMirror(resellerId: string, pieces: SessionPiece[]) {
  try {
    const payload: LegacyDraftShape = { pieces, updated_at: new Date().toISOString() }
    localStorage.setItem(LEGACY_DRAFT_PREFIX + resellerId, JSON.stringify(payload))
  } catch {
    /* localStorage indisponível — o banco é a fonte oficial */
  }
}

function clearLegacyDraft(resellerId: string) {
  try {
    localStorage.removeItem(LEGACY_DRAFT_PREFIX + resellerId)
  } catch {
    /* noop */
  }
}

export interface SessionChangeInput {
  action: 'move' | 'charge' | 'start' | 'finalize'
  productId?: string
  productCode?: string
  productName?: string
  fromBucket?: DevolutionBucket
  toBucket?: DevolutionBucket
  detail?: string
}

export interface UseReturnSessionOptions {
  /** Usuário logado (nome exibido no aviso e no histórico). */
  currentUserName?: string
  /** Maleta de origem para gravar na sessão no autosave. */
  deliveryId?: string
  deliveryCode?: string
}

export interface UseReturnSessionResult {
  session: ReturnSessionRecord | null
  /** Histórico de eventos (mais recente primeiro), autor/data do servidor. */
  events: ReturnEventRecord[]
  /** Aviso não-bloqueante quando a sessão foi aberta por outro usuário. */
  openedByOtherNotice: string | null
  isSaving: boolean
  /** Carrega (ou recarrega) a sessão aberta da revendedora. */
  loadSession: () => Promise<LoadSessionResult | null>
  /** Enfileira autosave (debounce ~800ms) + os eventos desta alteração. */
  queueChange: (rows: DevolutionRows, events?: SessionChangeInput[]) => void
  /** Finaliza a sessão vinculando o acerto (chamado após o processReturn). */
  finalizeSession: (returnId: string, summary?: string) => Promise<void>
  /** Tenta importar o rascunho local; true se importou (aí limpa o rascunho). */
  importLegacyDraftIfEmpty: () => Promise<boolean>
}

function formatTime(dateStr: string): string {
  try {
    const d = new Date(dateStr)
    if (isNaN(d.getTime())) return '—'
    return new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(d)
  } catch {
    return '—'
  }
}

export function useReturnSession(
  resellerId: string,
  options: UseReturnSessionOptions = {},
): UseReturnSessionResult {
  const [session, setSession] = useState<ReturnSessionRecord | null>(null)
  const [events, setEvents] = useState<ReturnEventRecord[]>([])
  const [openedByOtherNotice, setOpenedByOtherNotice] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)

  // Refs: o autosave debounced lê o estado corrente sem re-render nem stale closure.
  const latestRowsRef = useRef<DevolutionRows | null>(null)
  const pendingEventsRef = useRef<SessionChangeInput[]>([])
  const saveTimerRef = useRef<number | null>(null)
  const deliveryRef = useRef<{ id?: string; code?: string }>({})
  const userNameRef = useRef<string>(options.currentUserName || '')
  const startedRef = useRef(false)

  useEffect(() => {
    deliveryRef.current = { id: options.deliveryId, code: options.deliveryCode }
  }, [options.deliveryId, options.deliveryCode])

  useEffect(() => {
    userNameRef.current = options.currentUserName || ''
  }, [options.currentUserName])

  const applyNotice = useCallback((loaded: ReturnSessionRecord | null) => {
    if (loaded && loaded.status === 'open') {
      const sameUser = !!loaded.opened_by_name && loaded.opened_by_name === userNameRef.current
      setOpenedByOtherNotice(
        sameUser
          ? null
          : `Sessão aberta por ${loaded.opened_by_name || 'outro usuário'} às ${formatTime(
              loaded.created,
            )} — você está continuando a mesma devolução.`,
      )
    } else {
      setOpenedByOtherNotice(null)
    }
  }, [])

  const loadSession = useCallback(async (): Promise<LoadSessionResult | null> => {
    if (!resellerId) return null
    try {
      const res = await returnSessionService.load(resellerId)
      setSession(res.session)
      setEvents(res.events || [])
      applyNotice(res.session)
      startedRef.current = !!res.session
      return res
    } catch {
      return null
    }
  }, [resellerId, applyNotice])

  const importLegacyDraftIfEmpty = useCallback(async (): Promise<boolean> => {
    if (!resellerId) return false
    const pieces = readLegacyDraft(resellerId)
    if (pieces.length === 0) return false
    try {
      const imported = await returnSessionService.importLocal({
        resellerId,
        pieces,
      })
      if (imported) {
        clearLegacyDraft(resellerId)
        const res = await loadSession()
        return !!res?.session
      }
      return false
    } catch {
      return false
    }
  }, [resellerId, loadSession])

  const flushSave = useCallback(async () => {
    if (!resellerId) return
    const rows = latestRowsRef.current
    if (!rows) return
    const pieces = rowsToSessionPieces(rows)
    // Espelho local: backup do dispositivo, importado se o banco estiver vazio.
    writeLocalMirror(resellerId, pieces)
    setIsSaving(true)
    try {
      const saved = await returnSessionService.save({
        resellerId,
        pieces,
        deliveryId: deliveryRef.current.id,
        deliveryCode: deliveryRef.current.code,
      })
      if (saved) {
        setSession(saved)
        applyNotice(saved)
      }
      // Eventos pendentes desta rajada → rota de log (um por alteração).
      const pending = pendingEventsRef.current
      pendingEventsRef.current = []
      for (const ev of pending) {
        try {
          await returnSessionService.logEvent({
            resellerId,
            action: ev.action,
            productId: ev.productId,
            productCode: ev.productCode,
            productName: ev.productName,
            fromBucket: ev.fromBucket,
            toBucket: ev.toBucket,
            detail: ev.detail,
          })
          setEvents((prev) => [
            {
              id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              action: ev.action,
              product_id: ev.productId || '',
              product_code: ev.productCode || '',
              product_name: ev.productName || '',
              from_bucket: ev.fromBucket || '',
              to_bucket: ev.toBucket || '',
              actor_name: userNameRef.current || 'você',
              detail: ev.detail || '',
              after_reopen: false,
              created: new Date().toISOString(),
            },
            ...prev,
          ])
        } catch {
          /* evento perdido não bloqueia o autosave */
        }
      }
    } catch {
      // Autosave silencioso: a próxima alteração tenta de novo.
    } finally {
      setIsSaving(false)
    }
  }, [resellerId, applyNotice])

  const queueChange = useCallback(
    (rows: DevolutionRows, changeEvents?: SessionChangeInput[]) => {
      latestRowsRef.current = rows
      if (changeEvents && changeEvents.length > 0) {
        pendingEventsRef.current = [...pendingEventsRef.current, ...changeEvents]
      }
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
      // ~800ms: maior que a pausa de ~175ms que fecha a rajada do leitor USB,
      // o autosave só dispara depois que a rajada termina.
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null
        void flushSave()
      }, 800)
    },
    [flushSave],
  )

  // Descarrega o autosave pendente ao sair da página.
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
        if (latestRowsRef.current && resellerId) {
          void returnSessionService
            .save({
              resellerId,
              pieces: rowsToSessionPieces(latestRowsRef.current),
              deliveryId: deliveryRef.current.id,
              deliveryCode: deliveryRef.current.code,
            })
            .catch(() => undefined)
        }
      }
    }
  }, [resellerId])

  const finalizeSession = useCallback(
    async (returnId: string, summary?: string) => {
      if (!resellerId || !returnId) return
      try {
        await returnSessionService.finalize({ resellerId, returnId, summary })
        setSession(null)
        setOpenedByOtherNotice(null)
      } catch {
        /* sessão fica open; pode ser finalizada de novo depois */
      }
    },
    [resellerId],
  )

  return {
    session,
    events,
    openedByOtherNotice,
    isSaving,
    loadSession,
    queueChange,
    finalizeSession,
    importLegacyDraftIfEmpty,
  }
}
