import { useState } from 'react'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { getErrorMessage } from '@/lib/pocketbase/errors'

interface CleanupDetail {
  stock_item_id: string
  product_id: string
  quantity: number
  qtde_inicial: number | null
  product_found: boolean
}

interface CleanupResponse {
  success: boolean
  dry_run: boolean
  stock_items_deleted: number
  products_reverted: number
  details?: CleanupDetail[]
  error?: string
}

/**
 * Ferramenta de limpeza pontual (superadmin/admin): desfaz a importação Tecson
 * revendedora feita em 21/12/2026 entre 16:00:50 e 16:00:51 BRT na revendedora
 * Adriana_de_Oliveira_Mattos. Apaga as posses criadas na janela e devolve o
 * Estoque Inicial dos produtos; não toca em estoque físico, movimentações,
 * vendas nem em posses de outras janelas (ex.: maleta de 28/11).
 */
export function AdrianaCleanupCard({ role }: { role?: string }) {
  const allowed = role === 'superadmin' || role === 'admin'
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<CleanupResponse | null>(null)
  const [error, setError] = useState('')

  if (!allowed) return null

  async function run(dryRun: boolean) {
    setBusy(true)
    setError('')
    try {
      const res = await pb.send<CleanupResponse>(
        '/backend/v1/tecson/reseller-import/cleanup-adriana-20261221',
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
        <CardTitle>Limpeza: importação Tecson de 21/12 16:00 (Adriana)</CardTitle>
        <CardDescription>
          Apaga as posses criadas na importação de 21/12/2026 16:00:50–16:00:51 da revendedora
          Adriana_de_Oliveira_Mattos e devolve o Estoque Inicial dos produtos afetados. Não toca na
          maleta de 28/11, no estoque físico, em movimentações ou vendas.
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
            Executar limpeza
          </Button>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        {result?.success && (
          <div className="rounded-md border bg-muted/40 p-3 text-sm">
            <p className="font-medium">
              {result.dry_run
                ? `Prévia: ${result.stock_items_deleted} posse(s) seriam apagadas e ${result.products_reverted} produto(s) teriam o Estoque Inicial devolvido.`
                : `Limpeza concluída: ${result.stock_items_deleted} posse(s) apagada(s), ${result.products_reverted} produto(s) revertido(s).`}
            </p>
            {result.details && result.details.length > 0 && (
              <ul className="mt-2 max-h-48 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-muted-foreground">
                {result.details.map((d) => (
                  <li key={d.stock_item_id}>
                    posse {d.stock_item_id} · produto {d.product_id} · qty {d.quantity}
                    {d.qtde_inicial !== null ? ` · Estoque Inicial → ${d.qtde_inicial}` : ''}
                    {d.product_found ? '' : ' · PRODUTO NÃO ENCONTRADO'}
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
