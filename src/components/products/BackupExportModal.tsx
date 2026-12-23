/**
 * Modal de exportação de backup em LOTES (v0.0.402).
 * Lista os lotes (~100 produtos cada), avança sozinho, cada lote pronto
 * dispara o download do próprio ZIP. Lote com falha fica vermelho com
 * "Tentar novamente" (só aquele lote) e "Cancelar tudo". Resumo final.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Loader2, CheckCircle2, XCircle, Clock, Download, Archive } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  BACKUP_BATCH_SIZE,
  BackupBatchRunner,
  backupBlobDownload,
  type BackupBatchState,
} from '@/lib/productsBackupExport'

interface BackupExportModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

type Phase = 'idle' | 'running' | 'summary'

const STATUS_CONFIG: Record<
  BackupBatchState['status'],
  { label: string; icon: React.ReactNode; rowClass: string; badgeClass: string }
> = {
  pending: {
    label: 'Pendente',
    icon: <Clock className="h-3.5 w-3.5 text-[#6B655E]" />,
    rowClass: '',
    badgeClass: 'bg-[#F3EAD8] text-[#6B655E]',
  },
  downloading: {
    label: 'Baixando…',
    icon: <Loader2 className="h-3.5 w-3.5 animate-spin text-[#7A5C2E]" />,
    rowClass: 'bg-[#FDF9F0]',
    badgeClass: 'bg-[#C6A664]/20 text-[#7A5C2E]',
  },
  done: {
    label: 'Pronto',
    icon: <CheckCircle2 className="h-3.5 w-3.5 text-[#2E7D4F]" />,
    rowClass: 'bg-[#2E7D4F]/5',
    badgeClass: 'bg-[#2E7D4F]/10 text-[#2E7D4F]',
  },
  failed: {
    label: 'Falhou',
    icon: <XCircle className="h-3.5 w-3.5 text-[#B3261E]" />,
    rowClass: 'bg-[#B3261E]/5 border-l-2 border-[#B3261E]',
    badgeClass: 'bg-[#B3261E]/10 text-[#B3261E]',
  },
  cancelled: {
    label: 'Cancelado',
    icon: <Clock className="h-3.5 w-3.5 text-[#6B655E]" />,
    rowClass: 'opacity-60',
    badgeClass: 'bg-[#E5DFD5] text-[#6B655E]',
  },
}

export default function BackupExportModal({ open, onOpenChange }: BackupExportModalProps) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [batches, setBatches] = useState<BackupBatchState[]>([])
  const [startedAt, setStartedAt] = useState<Date | null>(null)
  const runnerRef = useRef<BackupBatchRunner | null>(null)

  const runner = useMemo(() => {
    if (!runnerRef.current) runnerRef.current = new BackupBatchRunner()
    return runnerRef.current
  }, [])

  // Inicia o fluxo automático ao abrir (nenhuma pergunta entre lotes).
  useEffect(() => {
    if (!open) return
    setPhase('running')
    setBatches([])
    setStartedAt(new Date())
    runner
      .run({
        onUpdate: (next) => setBatches(next),
        onBatchReady: (page, blob, filename) => {
          backupBlobDownload(blob, filename)
        },
      })
      .catch((err: unknown) => {
        console.error('backup batch run:', err)
      })
    return () => {
      // Fechar o modal para o processamento: mantém o que já foi baixado.
      runner.cancel()
    }
  }, [open, runner])

  const doneCount = batches.filter((b) => b.status === 'done').length
  const failedCount = batches.filter((b) => b.status === 'failed').length
  const cancelledCount = batches.filter((b) => b.status === 'cancelled').length
  const photosOk = batches.reduce((acc, b) => acc + (b.photosOk || 0), 0)
  const photosFailed = batches.reduce((acc, b) => acc + (b.photosFailed || 0), 0)
  const isRunning = phase === 'running' && batches.some((b) => b.status === 'downloading')
  const allSettled =
    batches.length > 0 &&
    batches.every((b) => b.status === 'done' || b.status === 'failed' || b.status === 'cancelled')
  const showSummary = allSettled || (failedCount > 0 && !isRunning)

  useEffect(() => {
    if (showSummary && phase !== 'summary') setPhase('summary')
  }, [showSummary, phase])

  const handleRetry = async (page: number) => {
    setPhase('running')
    try {
      await runner.retryBatch(page, {
        onUpdate: (next) => setBatches(next),
        onBatchReady: (page2, blob, filename) => backupBlobDownload(blob, filename),
      })
    } catch (err: unknown) {
      console.error('backup retry:', err)
    }
  }

  const handleCancelAll = () => {
    runner.cancel()
    setBatches(
      batches.map((b) =>
        b.status === 'pending' || b.status === 'downloading' ? { ...b, status: 'cancelled' } : b,
      ),
    )
  }

  const handleClose = () => {
    runner.cancel()
    onOpenChange(false)
  }

  const totalBatches = batches.length
  const dateStamp = startedAt
    ? startedAt.toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10)

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-lg max-h-[85dvh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Archive className="h-5 w-5 text-[#7A5C2E]" />
            Exportar backup em lotes
          </DialogTitle>
          <DialogDescription>
            Cada lote (~{BACKUP_BATCH_SIZE} produtos) gera um ZIP próprio, baixado assim que fica
            pronto. O último lote inclui o CSV de consignação (maletas e posses por revendedora).
            Acumule os arquivos no computador antes da Limpeza da Adriana.
          </DialogDescription>
        </DialogHeader>

        {batches.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 py-10 text-[#6B655E]">
            <Loader2 className="h-6 w-6 animate-spin text-[#7A5C2E]" />
            <p className="text-sm">Consultando total de produtos…</p>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto border border-[#E5DFD5] rounded-lg divide-y divide-[#EFEAE1] -mx-1 px-1">
            {batches.map((b) => {
              const cfg = STATUS_CONFIG[b.status]
              return (
                <div
                  key={b.page}
                  className={cn('flex items-center gap-3 px-3 py-2.5', cfg.rowClass)}
                >
                  <span className="shrink-0">{cfg.icon}</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-[#2D2A26]">
                      Lote {b.page} de {totalBatches}
                    </p>
                    <p className="text-xs text-[#6B655E] truncate">
                      {b.status === 'done' &&
                        `${b.photosOk} foto(s)${b.photosFailed ? `, ${b.photosFailed} com falha` : ''}`}
                      {b.status === 'failed' && (b.error || 'Falha ao gerar o lote.')}
                      {(b.status === 'pending' || b.status === 'cancelled') &&
                        `produtos ${(b.page - 1) * BACKUP_BATCH_SIZE + 1}–${b.page * BACKUP_BATCH_SIZE}`}
                      {b.status === 'downloading' && 'gerando ZIP…'}
                    </p>
                    {b.status === 'failed' && b.failures.length > 0 && (
                      <p className="text-xs text-[#B3261E] mt-0.5">
                        {b.failures.length} foto(s) não baixada(s) neste lote
                      </p>
                    )}
                  </div>
                  {b.status === 'failed' ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 border-[#B3261E] text-[#B3261E] hover:bg-[#B3261E]/5"
                      onClick={() => handleRetry(b.page)}
                    >
                      <Download className="h-3.5 w-3.5 mr-1" />
                      Tentar novamente
                    </Button>
                  ) : (
                    <span
                      className={cn(
                        'text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap',
                        cfg.badgeClass,
                      )}
                    >
                      {cfg.label}
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {showSummary && (
          <div
            className={cn(
              'mt-3 rounded-lg border p-3 text-sm',
              failedCount > 0
                ? 'border-[#B3261E]/30 bg-[#B3261E]/5 text-[#2D2A26]'
                : 'border-[#2E7D4F]/30 bg-[#2E7D4F]/5 text-[#2D2A26]',
            )}
          >
            <p className="font-semibold">
              {failedCount === 0 && cancelledCount === 0
                ? 'Backup concluído!'
                : failedCount === 0
                  ? 'Backup interrompido (cancelado) — o que baixou está salvo.'
                  : 'Backup concluído com falhas:'}
            </p>
            <p className="mt-0.5 text-[#6B655E]">
              {doneCount} lote(s) baixado(s)
              {failedCount > 0 && `, ${failedCount} com falha`}
              {cancelledCount > 0 && `, ${cancelledCount} cancelado(s)`} · {photosOk} foto(s) ok
              {photosFailed > 0 && `, ${photosFailed} com falha`}
            </p>
            {failedCount > 0 && (
              <p className="mt-1 text-xs text-[#6B655E]">
                Use "Tentar novamente" no lote vermelho para baixar o que falta.
              </p>
            )}
          </div>
        )}

        <DialogFooter className="mt-4 gap-2">
          {isRunning && (
            <Button
              type="button"
              variant="outline"
              className="border-[#B3261E] text-[#B3261E] hover:bg-[#B3261E]/5"
              onClick={handleCancelAll}
            >
              Cancelar tudo
            </Button>
          )}
          <Button
            type="button"
            className="bg-[#7A5C2E] hover:bg-[#5E4522] text-white"
            onClick={handleClose}
          >
            {phase === 'summary' ? 'Fechar' : 'Rodar em segundo plano'}
          </Button>
        </DialogFooter>
        <p className="text-[11px] text-[#6B655E] -mt-2">
          Arquivos: backup_produtos_{dateStamp}_loteNN_deTT.zip
        </p>
      </DialogContent>
    </Dialog>
  )
}
