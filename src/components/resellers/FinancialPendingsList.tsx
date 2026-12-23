/**
 * Histórico de pendências financeiras: acertos (reseller_returns) com saldo
 * devedor e pendências avulsas (reseller_issues) ainda não quitadas. Alimenta a
 * página "Devolução & Pendências" (sem a antiga tabela de conferência).
 */
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import { resellerService } from '@/services/resellerService'
import { resellerStockService } from '@/services/resellerStockService'
import { Reseller, ResellerIssue, ResellerReturn } from '@/types'
import { formatCurrency, formatDateTime } from '@/lib/formatters'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { AlertTriangle, ExternalLink, Eye, Loader2, RefreshCw } from 'lucide-react'

export interface FinancialPendingEntry {
  key: string
  kind: 'acerto' | 'issue'
  resellerId: string
  resellerName: string
  code: string
  value: number
  date: string
  detail: string
  /** id do acerto (reseller_returns) quando kind='acerto' — abre a tela "Ver acerto" */
  returnId?: string
}

export function useFinancialPendings(resellerId?: string) {
  const [entries, setEntries] = useState<FinancialPendingEntry[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    setIsLoading(true)
    Promise.all([
      resellerStockService.getReturns(),
      resellerStockService.getIssues(),
      resellerService.getResellers({}).catch(() => [] as Reseller[]),
    ])
      .then(([returns, issues, resellers]) => {
        if (cancelled) return
        const nameOf = new Map(resellers.map((r) => [r.id, r.name]))
        const matchesReseller = (id: string) => !resellerId || id === resellerId
        const acertos: FinancialPendingEntry[] = returns
          .filter(
            (ret: ResellerReturn) =>
              (ret.balance_due || 0) > 0.009 && matchesReseller(ret.reseller),
          )
          .map((ret: ResellerReturn) => ({
            key: `acerto-${ret.id}`,
            kind: 'acerto' as const,
            resellerId: ret.reseller,
            resellerName: ret.expand?.reseller?.name || nameOf.get(ret.reseller) || 'Revendedora',
            code: ret.code || '',
            value: ret.balance_due || 0,
            date: ret.created,
            returnId: ret.id,
            detail: `Acerto ${ret.code || ''} · pago ${formatCurrency(ret.total_paid || 0)} de ${formatCurrency(ret.total_financial_due || 0)}`,
          }))
        const issuesPending: FinancialPendingEntry[] = issues
          .filter((iss: ResellerIssue) => iss.status === 'pending' && matchesReseller(iss.reseller))
          .map((iss: ResellerIssue) => ({
            key: `issue-${iss.id}`,
            kind: 'issue' as const,
            resellerId: iss.reseller,
            resellerName: iss.expand?.reseller?.name || nameOf.get(iss.reseller) || 'Revendedora',
            code: iss.expand?.return_ref?.code || '',
            value: iss.scaglioni_due_total || 0,
            date: iss.created,
            detail: `Pendência · ${iss.reason || 'outros'} · ${iss.quantity || 0} peça(s)`,
          }))
        setEntries([...acertos, ...issuesPending])
      })
      .catch((err) => {
        console.error('Erro ao carregar pendências financeiras:', err)
        toast.error('Erro ao carregar pendências financeiras.')
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [attempt, resellerId])

  return { entries, isLoading, reload: () => setAttempt((a) => a + 1) }
}

export function FinancialPendingsList({ resellerId }: { resellerId?: string }) {
  const { entries, isLoading, reload } = useFinancialPendings(resellerId)

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-serif text-sm font-bold text-[#2D2A26]">
          Pendências financeiras ({entries.length})
        </h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={reload}
          className="border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] text-xs"
        >
          <RefreshCw className="h-3.5 w-3.5 mr-1" />
          Atualizar
        </Button>
      </div>

      {isLoading ? (
        <div className="py-12 text-center text-xs text-[#8C8275] flex items-center justify-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" /> Carregando pendências...
        </div>
      ) : entries.length === 0 ? (
        <Card className="border-[#E5DFD5] p-12 text-center">
          <p className="text-sm font-semibold text-[#2D2A26]">
            Nenhuma pendência financeira em aberto
          </p>
          <p className="text-xs text-[#6B655E] mt-1">
            Todos os acertos estão quitados e não há extravios a cobrar.
          </p>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {entries.map((entry) => (
            <Card
              key={entry.key}
              className="border-[#E5DFD5] bg-white hover:shadow-md transition-shadow"
            >
              <CardContent className="p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Badge
                    className={
                      entry.kind === 'acerto'
                        ? 'bg-amber-100 text-amber-800 hover:bg-amber-100 text-[10px]'
                        : 'bg-red-100 text-red-800 hover:bg-red-100 text-[10px]'
                    }
                  >
                    {entry.kind === 'acerto' ? 'Acerto em aberto' : 'Pendência a cobrar'}
                  </Badge>
                  <span className="text-[10px] text-[#8C8275]">{formatDateTime(entry.date)}</span>
                </div>
                <p className="font-serif text-sm font-bold text-[#2D2A26]">{entry.resellerName}</p>
                <p className="text-[11px] text-[#6B655E]">{entry.detail}</p>
                <p className="text-base font-bold text-[#7A5C2E] flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                  {formatCurrency(entry.value)}
                </p>
                <div className="flex gap-2">
                  {entry.kind === 'acerto' && entry.returnId && (
                    <Button
                      asChild
                      size="sm"
                      className="flex-1 bg-[#7A5C2E] hover:bg-[#634923] text-white text-xs"
                    >
                      <Link to={`/revendedoras/acerto/${entry.returnId}`}>
                        <Eye className="h-3.5 w-3.5 mr-1.5" />
                        Ver acerto
                      </Link>
                    </Button>
                  )}
                  <Button
                    asChild
                    size="sm"
                    variant="outline"
                    className={
                      entry.kind === 'acerto' && entry.returnId
                        ? 'flex-1 border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] text-xs'
                        : 'w-full bg-[#7A5C2E] hover:bg-[#634923] text-white text-xs border-0'
                    }
                  >
                    <Link to={`/revendedoras/devolucao?reseller=${entry.resellerId}`}>
                      <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
                      Abrir devolução
                    </Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}
