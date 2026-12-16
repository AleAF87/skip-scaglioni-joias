import React, { useMemo } from 'react'
import { CalendarClock, AlertTriangle, Timer, Clock3 } from 'lucide-react'
import { ResellerDelivery } from '@/types'
import { formatDate } from '@/lib/formatters'

/**
 * Quadro de prazos de devolução das maletas (v0.0.391).
 *
 * Três situações, cada uma em cor própria:
 *  - "Faltam 10 dias": prazo entre amanhã e hoje+10 (amber)
 *  - "Vencem hoje": prazo = hoje (azul)
 *  - "Prazo estourado": prazo anterior a hoje (vermelho)
 *
 * Uma maleta entra no quadro quando tem prazo definido, não está cancelada e
 * ainda não foi 100% devolvida (o chamador decide via isDeliveryOpen).
 */

function todayLocalIso(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function diffDaysIso(isoDate: string, todayIso: string): number {
  // Datas ISO (YYYY-MM-DD) comparadas como dias corridos — sem fuso/hora
  const a = Date.UTC(
    Number(isoDate.slice(0, 4)),
    Number(isoDate.slice(5, 7)) - 1,
    Number(isoDate.slice(8, 10)),
  )
  const b = Date.UTC(
    Number(todayIso.slice(0, 4)),
    Number(todayIso.slice(5, 7)) - 1,
    Number(todayIso.slice(8, 10)),
  )
  return Math.round((a - b) / 86400000)
}

export interface DeadlineEntry {
  delivery: ResellerDelivery
  resellerName: string
  daysLeft: number
  deadline: string
}

function sortEntries(a: DeadlineEntry, b: DeadlineEntry) {
  return a.daysLeft - b.daysLeft
}

interface Props {
  /** Entregas (maletas) a considerar — já filtradas pelo chamador. */
  deliveries: ResellerDelivery[]
  /** Nome da revendedora para exibir em cada linha. */
  resellerNameOf?: (d: ResellerDelivery) => string
  /** Função opcional para excluir maletas já devolvidas/finalizadas. */
  isDeliveryOpen?: (d: ResellerDelivery) => boolean
  className?: string
}

export const DeliveryDeadlinesBoard: React.FC<Props> = ({
  deliveries,
  resellerNameOf = (d) => d.expand?.reseller?.name || '—',
  isDeliveryOpen,
  className,
}) => {
  const todayIso = todayLocalIso()

  const entries = useMemo(() => {
    const today = todayLocalIso()
    const list = (deliveries || []).filter((d) => {
      if (d.status === 'cancelled') return false
      if (!d.return_deadline) return false
      if (isDeliveryOpen && !isDeliveryOpen(d)) return false
      return true
    })
    const mapped: DeadlineEntry[] = list.map((d) => ({
      delivery: d,
      resellerName: resellerNameOf(d),
      daysLeft: diffDaysIso(d.return_deadline as string, today),
      deadline: d.return_deadline as string,
    }))
    return mapped
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deliveries, todayIso, isDeliveryOpen, resellerNameOf])

  const overdue = entries.filter((e) => e.daysLeft < 0).sort(sortEntries)
  const dueToday = entries.filter((e) => e.daysLeft === 0).sort(sortEntries)
  const dueSoon = entries.filter((e) => e.daysLeft > 0 && e.daysLeft <= 10).sort(sortEntries)

  const renderList = (items: DeadlineEntry[], emptyLabel: string) => {
    if (items.length === 0) {
      return <p className="text-xs text-[#6B655E] italic px-1 pb-1">{emptyLabel}</p>
    }
    return (
      <ul className="space-y-1.5">
        {items.map((e) => (
          <li
            key={e.delivery.id}
            className="text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-0.5 bg-white/70 rounded-md px-2 py-1.5 border border-black/5"
          >
            <span className="font-medium text-[#2D2A26]">{e.resellerName}</span>
            <span className="text-[#6B655E]">
              Maleta{' '}
              <span className="font-mono font-semibold text-[#7A5C2E]">#{e.delivery.code}</span>
              {' · '}
              {e.daysLeft <= 0 ? (
                <strong>{formatDate(e.deadline)}</strong>
              ) : (
                <>
                  {formatDate(e.deadline)}
                  <span className="text-[#6B655E]">
                    {' '}
                    ({e.daysLeft === 1 ? 'falta 1 dia' : `faltam ${e.daysLeft} dias`})
                  </span>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    )
  }

  return (
    <div
      className={
        className ||
        'grid grid-cols-1 md:grid-cols-3 gap-4 bg-white border border-[#E5DFD5] rounded-xl p-4 shadow-xs'
      }
    >
      {/* Faltam 10 dias */}
      <div className="rounded-lg border border-amber-300 bg-amber-50 p-3">
        <div className="flex items-center gap-1.5 mb-2">
          <Timer className="h-4 w-4 text-amber-600" />
          <span className="text-xs font-bold text-amber-800">FALTAM 10 DIAS</span>
        </div>
        {renderList(dueSoon, 'Nenhuma maleta vencendo nos próximos 10 dias.')}
      </div>
      {/* Vencem hoje */}
      <div className="rounded-lg border border-sky-300 bg-sky-50 p-3">
        <div className="flex items-center gap-1.5 mb-2">
          <Clock3 className="h-4 w-4 text-sky-600" />
          <span className="text-xs font-bold text-sky-800">VENCEM HOJE</span>
        </div>
        {renderList(dueToday, 'Nenhuma maleta vence hoje.')}
      </div>
      {/* Prazo estourado */}
      <div className="rounded-lg border border-red-300 bg-red-50 p-3">
        <div className="flex items-center gap-1.5 mb-2">
          <AlertTriangle className="h-4 w-4 text-red-600" />
          <span className="text-xs font-bold text-red-800">PRAZO ESTOURADO</span>
        </div>
        {renderList(overdue, 'Nenhuma maleta com prazo estourado.')}
      </div>
      {/* Rodapé */}
      <div className="md:col-span-3 flex items-center gap-1.5 text-xs text-[#6B655E]">
        <CalendarClock className="h-3.5 w-3.5" />
        Prazos de devolução das maletas em aberto (prazo definido na entrega, editável na maleta).
      </div>
    </div>
  )
}
