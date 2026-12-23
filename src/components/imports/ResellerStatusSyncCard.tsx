import { useState } from 'react'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { getErrorMessage } from '@/lib/pocketbase/errors'

interface SyncDetail {
  reseller_id: string
  user_id: string
  name?: string
  email?: string
  user_status: string
  current_reseller_status: string
  final_reseller_status: string
  fixed?: boolean
}

interface SyncResponse {
  success: boolean
  dry_run: boolean
  users_checked: number
  misaligned: number
  fixed: number
  details?: SyncDetail[]
  error?: string
}

const STATUS_LABEL: Record<string, string> = {
  active: 'ativa',
  disabled: 'desativada',
  rejected: 'reprovada',
  pending: 'pendente',
}

/**
 * Ferramenta de reparo (superadmin/admin): alinha o status do registro em
 * Revendedoras ao status REAL do usuário (role=reseller), para TODOS os casos
 * dessincronizados — ex.: usuário desativado em Usuários mas registro ainda
 * 'active', que por isso aparece no seletor da importação Tecson. Padrão dos
 * reparos existentes: prévia (dry run) obrigatória; idempotente.
 */
export function ResellerStatusSyncCard({ role }: { role?: string }) {
  const allowed = role === 'superadmin' || role === 'admin'
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<SyncResponse | null>(null)
  const [error, setError] = useState('')

  if (!allowed) return null

  async function run(dryRun: boolean) {
    setBusy(true)
    setError('')
    try {
      const res = await pb.send<SyncResponse>('/backend/v1/resellers/sync-status-repair', {
        method: 'POST',
        body: { dry_run: dryRun },
      })
      setResult(res)
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="border-amber-400/60">
      <CardHeader>
        <CardTitle>Reparo: sincronismo de status usuário ↔ revendedora</CardTitle>
        <CardDescription>
          Alinha o status do registro em Revendedoras ao status real do usuário (papel Revendedor)
          em TODOS os casos dessincronizados — ex.: usuário desativado em Usuários cujo registro
          continua ativo e por isso aparece no seletor da importação e em /revendedoras. Prévia sem
          gravar; executar é idempotente. Não toca em posse, estoque, entregas ou importadores.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => run(true)}>
            {busy ? 'Verificando…' : 'Ver prévia (dry run)'}
          </Button>
          <Button
            variant="destructive"
            disabled={busy || !result?.success || !result?.dry_run || result.misaligned === 0}
            onClick={() => run(false)}
          >
            Executar reparo
          </Button>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        {result?.success && (
          <div className="rounded-md border bg-muted/40 p-3 text-sm">
            <p className="font-medium">
              {result.dry_run
                ? `Prévia: ${result.misaligned} registro(s) dessincronizado(s) em ${result.users_checked} revendedor(a(s) verificada(s). Nada foi gravado.`
                : `Reparo concluído: ${result.fixed} registro(s) corrigido(s) em Revendedoras.`}
            </p>
            {result.details && result.details.length > 0 && (
              <ul className="mt-2 max-h-64 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-muted-foreground">
                {result.details.map((d) => (
                  <li key={d.reseller_id}>
                    {d.name || '—'} ({d.email || d.user_id}) — usuário{' '}
                    {STATUS_LABEL[d.user_status] || d.user_status}, registro em Revendedoras{' '}
                    {STATUS_LABEL[d.current_reseller_status] || d.current_reseller_status} →{' '}
                    {STATUS_LABEL[d.final_reseller_status] || d.final_reseller_status}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
