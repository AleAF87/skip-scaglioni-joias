import { useState } from 'react'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { getErrorMessage } from '@/lib/pocketbase/errors'

interface BackfillDetail {
  user_id: string
  email?: string
  name?: string
  created: boolean
  reason?: string
}

interface BackfillResponse {
  success: boolean
  dry_run: boolean
  users_found: number
  resellers_created: number
  details?: BackfillDetail[]
  error?: string
}

/**
 * Ferramenta de reparo (superadmin/admin): cria o registro em resellers para
 * usuários com papel Revendedor que ficaram sem ele (bug do modal "Novo
 * Usuário" antes do hook users_reseller_create.js) — padrão das limpezas/reparos
 * existentes: prévia obrigatória (dry run) antes de gravar; idempotente.
 */
export function ResellerBackfillCard({ role }: { role?: string }) {
  const allowed = role === 'superadmin' || role === 'admin'
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<BackfillResponse | null>(null)
  const [error, setError] = useState('')

  if (!allowed) return null

  async function run(dryRun: boolean) {
    setBusy(true)
    setError('')
    try {
      const res = await pb.send<BackfillResponse>('/backend/v1/resellers/backfill-orphans', {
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
        <CardTitle>Reparo: revendedoras órfãs (usuário sem registro em Revendedoras)</CardTitle>
        <CardDescription>
          Lista usuários com papel Revendedor (ativos) que NÃO têm registro na coleção Revendedoras
          e cria o registro faltante com os dados do próprio usuário (comissão 30%). Prévia sem
          gravar; executar é idempotente — reexecutar não duplica nada.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => run(true)}>
            {busy ? 'Verificando…' : 'Ver prévia (dry run)'}
          </Button>
          <Button
            variant="destructive"
            disabled={busy || !result?.success || !result?.dry_run || result.users_found === 0}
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
                ? `Prévia: ${result.users_found} revendedora(s) órfã(s) encontrada(s). Nada foi gravado.`
                : `Reparo concluído: ${result.resellers_created} registro(s) criado(s) em Revendedoras.`}
            </p>
            {result.details && result.details.length > 0 && (
              <ul className="mt-2 max-h-64 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-muted-foreground">
                {result.details.map((d) => (
                  <li key={d.user_id}>
                    {d.name || '—'} ({d.email || d.user_id}) — {d.reason}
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
