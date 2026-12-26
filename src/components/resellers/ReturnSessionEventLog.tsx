import { useState } from 'react'
import { History } from 'lucide-react'

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Badge } from '@/components/ui/badge'
import { SESSION_EVENT_ACTION_LABEL, type ReturnEventRecord } from '@/services/returnSessionService'
import { formatDateTime } from '@/lib/formatters'

const BUCKET_LABEL: Record<string, string> = {
  bag: 'Maleta',
  devolvidos: 'Devolver',
  vendidas: 'Vendidas',
  extraviado: 'Extraviado',
}

function eventLine(ev: ReturnEventRecord): string {
  const parts: string[] = []
  const label = SESSION_EVENT_ACTION_LABEL[ev.action] || ev.action
  if (ev.action === 'move') {
    const from = BUCKET_LABEL[ev.from_bucket] || ev.from_bucket
    const to = BUCKET_LABEL[ev.to_bucket] || ev.to_bucket
    parts.push(`${from} → ${to}`)
  }
  if (ev.detail) parts.push(ev.detail)
  return parts.join(' · ')
}

/**
 * Histórico de eventos da sessão de devolução (data/hora e autor do servidor).
 * Colapsado por padrão para não competir com as tabelas de leitura.
 */
export function ReturnSessionEventLog({ events }: { events: ReturnEventRecord[] }) {
  const [isOpen, setIsOpen] = useState(false)

  if (events.length === 0) return null

  return (
    <Accordion
      type="single"
      collapsible
      value={isOpen ? 'log' : ''}
      onValueChange={(v) => setIsOpen(v === 'log')}
    >
      <AccordionItem value="log" className="border-none">
        <AccordionTrigger className="py-2 text-sm text-muted-foreground hover:no-underline">
          <span className="flex items-center gap-2">
            <History className="h-4 w-4" />
            Histórico da sessão ({events.length})
          </span>
        </AccordionTrigger>
        <AccordionContent>
          <ul className="space-y-1.5 max-h-60 overflow-y-auto text-sm">
            {events.map((ev) => (
              <li key={ev.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="text-xs text-muted-foreground tabular-nums">
                  {formatDateTime(ev.created)}
                </span>
                <Badge variant="outline" className="text-[11px] px-1.5 py-0">
                  {SESSION_EVENT_ACTION_LABEL[ev.action] || ev.action}
                </Badge>
                {ev.product_code ? (
                  <span className="font-mono text-xs">{ev.product_code}</span>
                ) : null}
                {ev.product_name ? (
                  <span className="truncate max-w-64">{ev.product_name}</span>
                ) : null}
                {eventLine(ev) ? (
                  <span className="text-muted-foreground text-xs">{eventLine(ev)}</span>
                ) : null}
                <span className="text-xs font-medium text-muted-foreground">
                  — {ev.actor_name || '—'}
                </span>
              </li>
            ))}
          </ul>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  )
}
