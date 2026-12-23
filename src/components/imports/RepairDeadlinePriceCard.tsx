import { useState } from 'react'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { getErrorMessage } from '@/lib/pocketbase/errors'

interface RepairDeliveryDetail {
  delivery_id: string
  code: string
  reseller: string
  created: string
  current_deadline: string
  new_deadline: string
  fixed: boolean
  reason: string
}

interface RepairPossessionDetail {
  possession_id: string
  reseller: string
  product_code: string
  current_price: number
  new_price: number
  fixed: boolean
  reason: string
}

interface RepairResponse {
  success: boolean
  dry_run: boolean
  deliveries_found: number
  deliveries_fixed: number
  possessions_found: number
  possessions_fixed: number
  deliveries: RepairDeliveryDetail[]
  possessions: RepairPossessionDetail[]
  error?: string
}

function brDate(ymd: string) {
  if (!ymd || ymd.length < 10) return ymd || '—'
  const parts = ymd.slice(0, 10).split('-')
  return parts.length === 3 ? parts[2] + '/' + parts[1] + '/' + parts[0] : ymd
}

/**
 * Ferramenta de reparo pontual (superadmin/admin, v0.0.412): (a) prazos das 4
 * maletas importadas do Tecson em 23/12 (códigos 21–24) saíram com 30 dias —
 * a regra nova é 15 dias (created + 15 = 07/01/2027); (b) posse da revendedora
 * Adriana do produto 622134 sai de R$ 220 para R$ 199 (preço do CSV). NÃO toca
 * em maletas de outros dias, entregas manuais ou posse 501781 (R$ 210 correto).
 * Idempotente; prévia (dry run) obrigatória, mesmo padrão dos demais reparos.
 */
export function RepairDeadlinePriceCard({ role }: { role?: string }) {
  const allowed = role === 'superadmin' || role === 'admin'
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<RepairResponse | null>(null)
  const [error, setError] = useState('')

  if (!allowed) return null

  async function run(dryRun: boolean) {
    setBusy(true)
    setError('')
    try {
      const res = await pb.send<RepairResponse>(
        '/backend/v1/tecson/reseller-import/repair-412-deadline-price',
        { method: 'POST', body: { dry_run: dryRun } },
      )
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
        <CardTitle>Reparo: prazo 15 dias + preço do CSV (importação 23/12)</CardTitle>
        <CardDescription>
          Corrige o prazo de devolução das 4 maletas importadas do Tecson em 23/12 (códigos 21–24),
          que saíram com 30 dias — a regra nova para maleta IMPORTADA é 15 dias (23/12 + 15 =
          07/01/2027). Ajusta também a posse da revendedora Adriana do produto 622134 de R$ 220 para
          R$ 199 (preço do CSV). Maletas de outros dias, entregas manuais e a posse do produto
          501781 (R$ 210, já correto) não são tocadas. Prévia sem gravar; executar é idempotente.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => run(true)}>
            {busy ? 'Verificando…' : 'Ver prévia (dry run)'}
          </Button>
          <Button
            variant="destructive"
            disabled={busy || !result?.success || !result?.dry_run}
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
                ? `Prévia: ${result.deliveries_found} maleta(s) e ${result.possessions_found} posse(s) encontradas. Nada foi gravado.`
                : `Reparo concluído: ${result.deliveries_fixed} prazo(s) e ${result.possessions_fixed} preço(s) corrigido(s).`}
            </p>
            {result.deliveries && result.deliveries.length > 0 && (
              <ul className="mt-2 max-h-48 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-muted-foreground">
                {result.deliveries.map((d) => (
                  <li key={d.delivery_id}>
                    Maleta {d.code} · criada {brDate(d.created)} · prazo{' '}
                    {brDate(d.current_deadline)} → {brDate(d.new_deadline)}
                    {d.fixed ? ' (corrigido)' : ` (${d.reason})`}
                  </li>
                ))}
              </ul>
            )}
            {result.possessions && result.possessions.length > 0 && (
              <ul className="mt-1 max-h-24 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-muted-foreground">
                {result.possessions.map((p) => (
                  <li key={p.possession_id}>
                    Posse produto {p.product_code}: R$ {p.current_price.toFixed(2)} → R${' '}
                    {p.new_price.toFixed(2)}
                    {p.fixed ? ' (corrigido)' : ` (${p.reason})`}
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
