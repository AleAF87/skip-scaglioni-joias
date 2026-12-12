import { useState, useEffect } from 'react'
import { RotateCcw } from 'lucide-react'
import { Link } from 'react-router-dom'

import pb from '@/lib/pocketbase/client'
import { useAuth } from '@/contexts/AuthContext'
import { resellerService } from '@/services/resellerService'
import { Reseller } from '@/types'
import { Button } from '@/components/ui/button'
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
    </div>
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
