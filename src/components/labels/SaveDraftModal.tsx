import { useEffect, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useToast } from '@/hooks/use-toast'
import { NAMED_DRAFT_LIMIT, SavedListRecord, labelDraftService } from '@/services/labelDraftService'

/**
 * v0.0.341 — Salvamento NOMEADO do retrato da fila (LabelGenerationPage).
 * Título obrigatório; máx. 5 rascunhos por usuário (bloqueia ao atingir,
 * permitindo excluir um existente para abrir espaço).
 */

interface SaveDraftModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Nº de itens de produto no retrato (só informativo no botão de salvar). */
  itemCount: number
  /** Snapshot da fila de exibição real (topo → baixo), já filtrado. */
  getSnapshot: () => { code: string; quantity: number }[]
  /** Executa o salvamento de fato (grava no PocketBase) e devolve o resultado. */
  onSave: (
    title: string,
  ) => Promise<{ ok: true; id: string } | { ok: false; reason: 'limit' | 'error' }>
}

export function SaveDraftModal({
  open,
  onOpenChange,
  itemCount,
  getSnapshot,
  onSave,
}: SaveDraftModalProps) {
  const { toast } = useToast()
  const [title, setTitle] = useState('')
  const [saving, setSaving] = useState(false)
  const [existing, setExisting] = useState<SavedListRecord[]>([])
  const [limitReached, setLimitReached] = useState(false)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    labelDraftService
      .listMyNamedLists()
      .then((lists) => {
        if (cancelled) return
        setExisting(lists)
        setLimitReached(lists.length >= NAMED_DRAFT_LIMIT)
      })
      .catch(() => {
        /* listagem é informativa — o bloqueio real acontece no salvamento */
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open])

  const refresh = async () => {
    const lists = await labelDraftService.listMyNamedLists()
    setExisting(lists)
    setLimitReached(lists.length >= NAMED_DRAFT_LIMIT)
  }

  const handleSave = async () => {
    const clean = title.trim()
    if (!clean) {
      toast({ title: 'Informe um título para o rascunho.', variant: 'destructive' })
      return
    }
    const snapshot = getSnapshot()
    if (snapshot.length === 0) {
      toast({
        title: 'Nada a salvar: a fila não tem etiquetas de produto (apenas em branco ou vazia).',
        variant: 'destructive',
      })
      return
    }
    setSaving(true)
    try {
      const res = await onSave(clean)
      if (!res.ok) {
        const reason = (res as { reason?: 'limit' | 'error' }).reason
        if (reason === 'limit') {
          toast({
            title: `Limite de ${NAMED_DRAFT_LIMIT} rascunhos salvos atingido. Exclua um abaixo para salvar outro.`,
            variant: 'destructive',
          })
          await refresh()
        } else {
          toast({ title: 'Não foi possível salvar o rascunho.', variant: 'destructive' })
        }
        return
      }
      setTitle('')
      await refresh()
      onOpenChange(false)
      toast({ title: `Rascunho "${clean}" salvo.` })
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (rec: SavedListRecord) => {
    const ok = await labelDraftService.deleteList(rec.id)
    if (ok) {
      toast({ title: `Rascunho "${rec.title}" excluído.` })
      await refresh()
    } else {
      toast({ title: 'Não foi possível excluir (só o dono pode).', variant: 'destructive' })
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg bg-white">
        <DialogHeader>
          <DialogTitle>Salvar rascunho</DialogTitle>
          <DialogDescription>
            Guarda um retrato da fila atual ({itemCount} {itemCount === 1 ? 'item' : 'itens'}, na
            ordem exibida). As etiquetas em branco não entram.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="draft-title">Título do rascunho *</Label>
            <Input
              id="draft-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ex.: Coleção primavera — loja centro"
              maxLength={120}
              autoComplete="off"
              aria-required="true"
            />
          </div>

          {loading ? (
            <p className="py-2 text-sm text-[#6B655E]">Buscando rascunhos…</p>
          ) : limitReached ? (
            <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">
              Limite de {NAMED_DRAFT_LIMIT} rascunhos salvos atingido. Exclua um abaixo para salvar
              outro.
            </p>
          ) : null}

          {existing.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-[#6B655E] uppercase tracking-wide mb-1.5">
                Seus rascunhos ({existing.length}/{NAMED_DRAFT_LIMIT})
              </p>
              <ul className="max-h-40 overflow-y-auto divide-y divide-[#F3EAD8] border border-[#F3EAD8] rounded-md">
                {existing.map((rec) => (
                  <li key={rec.id} className="flex items-center justify-between px-3 py-2 gap-2">
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-[#2D2A26] truncate">
                        {rec.title}
                      </span>
                      <span className="block text-xs text-[#6B655E]">
                        {rec.items.length} {rec.items.length === 1 ? 'item' : 'itens'}
                      </span>
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleDelete(rec)}
                      className="text-red-700 border-red-200 hover:bg-red-50 shrink-0"
                      aria-label={`Excluir rascunho ${rec.title}`}
                    >
                      Excluir
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving || limitReached || !title.trim()}
            >
              Salvar
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
