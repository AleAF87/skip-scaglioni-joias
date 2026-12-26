import { useState, useEffect, useCallback } from 'react'
import { Eye, RotateCcw } from 'lucide-react'
import { Link } from 'react-router-dom'

import pb from '@/lib/pocketbase/client'
import { useAuth } from '@/contexts/AuthContext'
import { resellerService } from '@/services/resellerService'
import { returnSessionService, type SettlementSummary } from '@/services/returnSessionService'
import { Reseller } from '@/types'
import { formatCurrency } from '@/lib/formatters'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { FinancialPendingsList } from '@/components/resellers/FinancialPendingsList'

interface ResellerReturnsIssuesContentProps {
  reseller: Reseller
  /** Legado: as abas de conferência/histórico foram removidas — valor ignorado. */
  initialTab?: string
}

/**
 * "Devolução & Pendências" (v0.0.381): a antiga tabela "Conferência de Joias em
 * Poder de..." foi removida — ela duplicava a página /revendedoras/devolucao.
 * A página agora lista SOMENTE as pendências financeiras (acertos com saldo
 * devedor + pendências/extravios não quitados) via FinancialPendingsList, com
 * atalho para abrir a devolução da revendedora.
 */
export function ResellerReturnsIssuesContent({ reseller }: ResellerReturnsIssuesContentProps) {
  const { canManageInternal: canManage } = useAuth()

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Cabeçalho */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#E5DFD5] pb-5">
        <div>
          <div className="flex items-center gap-2 text-[#7A5C2E]">
            <RotateCcw className="h-5 w-5" />
            <h1 className="font-serif text-2xl font-bold tracking-tight text-[#2D2A26]">
              Devolução &amp; Pendências
            </h1>
          </div>
          <p className="text-sm text-[#6B655E] mt-1">
            {reseller?.name ? (
              <span>
                Pendências financeiras de <strong>{reseller.name}</strong> — acertos com saldo
                devedor e extravios aguardando quitação. A conferência e devolução de peças é feita
                na página <strong>Devolução</strong>.
              </span>
            ) : (
              'Acertos com saldo devedor e extravios aguardando quitação.'
            )}
          </p>
        </div>

        {canManage && reseller?.id && (
          <Link to={`/revendedoras/devolucao?reseller=${reseller.id}`}>
            <Button
              size="sm"
              className="bg-[#7A5C2E] hover:bg-[#634923] text-white text-xs flex items-center gap-1.5 shadow-xs"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Abrir Devolução de Peças
            </Button>
          </Link>
        )}
      </div>

      {/* Lista única: pendências financeiras */}
      <FinancialPendingsList resellerId={reseller?.id} />

      <PreviousSettlementsList resellerId={reseller?.id || ''} />
    </div>
  )
}

/**
 * C2 (v0.0.417): "Acertos anteriores" — todos os acertos da revendedora
 * (rota return-session/by-reseller-list, inclui os QUITADOS), cada linha com
 * código, data, resumo por destino e botão "Ver acerto".
 */
function PreviousSettlementsList({ resellerId }: { resellerId: string }) {
  const [rows, setRows] = useState<SettlementSummary[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!resellerId) return
    setIsLoading(true)
    setError(null)
    try {
      const res = await returnSessionService.listByReseller(resellerId)
      setRows(res)
    } catch {
      setError('Não foi possível carregar os acertos anteriores.')
    } finally {
      setIsLoading(false)
    }
  }, [resellerId])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <Card className="border-[#E5DFD5] bg-white">
      <CardHeader className="pb-3 border-b border-[#E5DFD5] bg-[#FDFBF7]">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-serif text-base font-bold text-[#2D2A26]">Acertos anteriores</h2>
          <Button size="sm" variant="ghost" onClick={() => void load()} className="text-xs">
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> Atualizar
          </Button>
        </div>
        <p className="text-[11px] text-[#6B655E] mt-1">
          Histórico completo de acertos desta revendedora, incluindo os quitados.
        </p>
      </CardHeader>
      <CardContent className="p-0">
        {isLoading ? (
          <p className="px-4 py-4 text-xs text-[#8C8275]">Carregando acertos...</p>
        ) : error ? (
          <p className="px-4 py-4 text-xs text-[#B3261E]">{error}</p>
        ) : rows.length === 0 ? (
          <p className="px-4 py-4 text-xs text-[#8C8275]">
            Nenhum acerto registrado ainda para esta revendedora.
          </p>
        ) : (
          <ul className="divide-y divide-[#E5DFD5]">
            {rows.map((row) => {
              const settled = row.financial_status === 'settled' || row.balance_due <= 0.009
              return (
                <li
                  key={row.id}
                  className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-bold text-[#2D2A26]">
                        Acerto {row.code || row.id.slice(0, 6)}
                      </span>
                      <span className="text-[11px] text-[#8C8275]">
                        {row.created?.slice(0, 10).split('-').reverse().join('/')}
                      </span>
                      {settled ? (
                        <span className="rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5 text-[10px] font-bold border border-emerald-300">
                          QUITADO
                        </span>
                      ) : (
                        <span className="rounded-full bg-amber-100 text-amber-800 px-2 py-0.5 text-[10px] font-bold border border-amber-300">
                          EM ABERTO
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#6B655E] mt-0.5">
                      Devolvidas {row.total_returned_qty} · Vendidas {row.total_sold_qty} ·
                      Extraviadas {row.total_pending_qty} · Saldo{' '}
                      <strong>{formatCurrency(row.balance_due)}</strong>
                      {row.delivery_code ? ` · Maleta ${row.delivery_code}` : ''}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    asChild
                    className="text-xs shrink-0 border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8]"
                  >
                    <Link to={`/revendedoras/acerto/${row.id}?reseller=${resellerId}`}>
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" /> Ver acerto
                    </Link>
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

export default function ResellerReturnsAndIssues() {
  const { user, isReseller, canManageInternal } = useAuth()

  const [currentReseller, setCurrentReseller] = useState<Reseller | null>(null)
  const [isLoadingContext, setIsLoadingContext] = useState(true)

  useEffect(() => {
    loadResellerContext()
  }, [user])

  const loadResellerContext = async () => {
    setIsLoadingContext(true)
    try {
      // Revendedora logada: sempre os próprios dados (nunca seletor).
      if (isReseller && user) {
        const r = await resellerService.getResellerByUserId(user.id)
        setCurrentReseller(r)
      }
      // Admin/operador/superadmin: suporte legado à rota /revendedoras/devolucoes-pendencias
      // com ?reseller=<id>. O acesso natural é pelo card da revendedora na página Revendedoras.
      else if (canManageInternal) {
        const params = new URLSearchParams(window.location.search)
        const targetId = params.get('reseller')
        if (targetId) {
          try {
            const r = await pb.collection('resellers').getOne<Reseller>(targetId, {
              expand: 'user',
            })
            setCurrentReseller(r)
          } catch {
            /* revendedora não encontrada */
          }
        }
      }
    } catch (err) {
      console.error('Erro ao identificar revendedora:', err)
    } finally {
      setIsLoadingContext(false)
    }
  }

  if (isLoadingContext) {
    return <div className="py-16 text-center text-xs text-[#8C8275]">Carregando contexto...</div>
  }

  if (!currentReseller) {
    return (
      <div className="py-16 text-center text-xs text-[#8C8275] max-w-md mx-auto space-y-2">
        <p>Nenhuma revendedora em foco.</p>
        <p className="text-[11px]">
          {isReseller
            ? 'Não foi possível localizar o cadastro da sua revendedora. Contate o administrador.'
            : 'Acesse as pendências pelo card da revendedora na página "Revendedoras".'}
        </p>
      </div>
    )
  }

  return <ResellerReturnsIssuesContent reseller={currentReseller} />
}
