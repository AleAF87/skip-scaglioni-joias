import { useCallback, useEffect, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import {
  AUTO_LIST_LIMIT,
  NAMED_DRAFT_LIMIT,
  SavedListOwnerSummary,
  SavedListRecord,
  labelDraftService,
} from '@/services/labelDraftService'
import { formatDateTime } from '@/lib/formatters'

/**
 * v0.0.341 — Carregamento em DOIS NÍVEIS (LabelGenerationPage):
 * nível 1 lista os usuários que têm salvamentos; nível 2 mostra os rascunhos
 * nomeados do usuário (título + data + nº de itens) e um item "Salvamentos
 * automáticos" que abre a lista das últimas 10 (data/hora + nº de itens +
 * prévia dos códigos). Carregar qualquer lista substitui a fila atual.
 */

interface LoadSavedListModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onLoad: (list: SavedListRecord) => void | Promise<void>
}

export function LoadSavedListModal({ open, onOpenChange, onLoad }: LoadSavedListModalProps) {
  const [owners, setOwners] = useState<SavedListOwnerSummary[] | null>(null)
  const [selectedOwner, setSelectedOwner] = useState<SavedListOwnerSummary | null>(null)
  const [allLists, setAllLists] = useState<SavedListRecord[] | null>(null)
  const [view, setView] = useState<'named' | 'auto'>('named')
  const [busyId, setBusyId] = useState<string | null>(null)

  const reset = useCallback(() => {
    setOwners(null)
    setSelectedOwner(null)
    setAllLists(null)
    setView('named')
  }, [])

  useEffect(() => {
    if (!open) return
    reset()
    labelDraftService
      .listOwners()
      .then(setOwners)
      .catch(() => setOwners([]))
  }, [open, reset])

  useEffect(() => {
    if (!selectedOwner) {
      setAllLists(null)
      return
    }
    let cancelled = false
    setAllLists(null)
    labelDraftService
      .listSavedLists(selectedOwner.ownerId)
      .then((l) => {
        if (!cancelled) setAllLists(l)
      })
      .catch(() => {
        if (!cancelled) setAllLists([])
      })
    return () => {
      cancelled = true
    }
  }, [selectedOwner])

  const namedLists = allLists?.filter((l) => l.kind === 'draft_list') ?? null
  const autoLists = allLists?.filter((l) => l.kind === 'auto_list') ?? null

  const handleLoad = async (rec: SavedListRecord) => {
    setBusyId(rec.id)
    try {
      await onLoad(rec)
      onOpenChange(false)
    } finally {
      setBusyId(null)
    }
  }

  const listButton = (rec: SavedListRecord) => (
    <li key={rec.id}>
      <button
        type="button"
        onClick={() => void handleLoad(rec)}
        disabled={busyId !== null}
        className="w-full text-left px-3 py-2.5 hover:bg-[#F3EAD8] focus-visible:outline-2 focus-visible:outline-[#7A5C2E] transition-colors disabled:opacity-50"
      >
        <span className="font-semibold text-sm text-[#2D2A26]">
          {rec.title}
          {busyId === rec.id ? ' — carregando…' : ''}
        </span>
        <span className="block text-xs text-[#6B655E] mt-0.5">
          {formatDateTime(rec.updatedAt)} — {rec.items.length}{' '}
          {rec.items.length === 1 ? 'item' : 'itens'}
        </span>
        {rec.items.length > 0 && (
          <span className="block text-xs font-mono text-[#6B655E] mt-0.5 truncate">
            prévia:{' '}
            {rec.items
              .slice(0, 5)
              .map((i) => i.code)
              .join(', ')}
            {rec.items.length > 5 ? ', …' : ''}
          </span>
        )}
      </button>
    </li>
  )

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o)
        if (!o) reset()
      }}
    >
      <DialogContent className="sm:max-w-lg bg-white">
        <DialogHeader>
          <DialogTitle>Carregar salvamento</DialogTitle>
          <DialogDescription>
            {selectedOwner
              ? `Salvamentos de ${selectedOwner.ownerName}. Carregar SUBSTITUI a fila atual.`
              : 'Escolha de quem carregar. Todos veem os salvamentos de todos.'}
          </DialogDescription>
        </DialogHeader>

        {!selectedOwner ? (
          owners === null ? (
            <p className="py-6 text-center text-sm text-[#6B655E]">Buscando salvamentos…</p>
          ) : owners.length === 0 ? (
            <p className="py-6 text-center text-sm text-[#6B655E]">
              Nenhum salvamento encontrado no momento.
            </p>
          ) : (
            <ul className="max-h-80 overflow-y-auto divide-y divide-[#F3EAD8]">
              {owners.map((o) => (
                <li key={o.ownerId}>
                  <button
                    type="button"
                    onClick={() => setSelectedOwner(o)}
                    className="w-full text-left px-3 py-2.5 hover:bg-[#F3EAD8] focus-visible:outline-2 focus-visible:outline-[#7A5C2E] transition-colors"
                  >
                    <span className="font-semibold text-sm text-[#2D2A26]">{o.ownerName}</span>
                    <span className="block text-xs text-[#6B655E] mt-0.5">
                      {o.namedCount} {o.namedCount === 1 ? 'rascunho' : 'rascunhos'}
                      {o.autoCount > 0
                        ? ` · ${o.autoCount} ${o.autoCount === 1 ? 'automático' : 'automáticos'}`
                        : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : view === 'named' ? (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setSelectedOwner(null)}
              className="text-sm font-semibold text-[#7A5C2E] hover:underline focus-visible:outline-2 focus-visible:outline-[#7A5C2E]"
            >
              ← Voltar para os usuários
            </button>

            {namedLists === null ? (
              <p className="py-4 text-center text-sm text-[#6B655E]">Carregando rascunhos…</p>
            ) : namedLists.length === 0 ? (
              <p className="py-4 text-center text-sm text-[#6B655E]">
                Este usuário não tem rascunhos nomeados (máx. {NAMED_DRAFT_LIMIT}).
              </p>
            ) : (
              <ul className="max-h-60 overflow-y-auto divide-y divide-[#F3EAD8]">
                {namedLists.map(listButton)}
              </ul>
            )}

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full justify-between"
              onClick={() => setView('auto')}
            >
              <span>Salvamentos automáticos</span>
              <span className="text-xs text-[#6B655E]">
                {autoLists ? `${autoLists.length} lista(s)` : 'últimas ' + AUTO_LIST_LIMIT}
              </span>
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setView('named')}
              className="text-sm font-semibold text-[#7A5C2E] hover:underline focus-visible:outline-2 focus-visible:outline-[#7A5C2E]"
            >
              ← Voltar para os rascunhos de {selectedOwner.ownerName}
            </button>

            <p className="text-xs font-semibold text-[#6B655E] uppercase tracking-wide">
              Últimas {AUTO_LIST_LIMIT} listas automáticas
            </p>

            {autoLists === null ? (
              <p className="py-4 text-center text-sm text-[#6B655E]">Carregando listas…</p>
            ) : autoLists.length === 0 ? (
              <p className="py-4 text-center text-sm text-[#6B655E]">
                Este usuário não tem salvamentos automáticos.
              </p>
            ) : (
              <ul className="max-h-60 overflow-y-auto divide-y divide-[#F3EAD8]">
                {autoLists.map(listButton)}
              </ul>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
