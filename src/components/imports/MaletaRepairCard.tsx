import { useState } from 'react'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { getErrorMessage } from '@/lib/pocketbase/errors'

interface RepairItemDetail {
  product_id?: string
  repaired: boolean
  reason?: string
  code?: string
  description?: string
  variation_sku?: string | null
  subtotal?: number
}

interface RepairDeliveryDetail {
  delivery_id: string
  code: string
  reseller: string
  items_total: number
  items_repaired: number
  items: RepairItemDetail[]
}

interface RepairResponse {
  success: boolean
  dry_run: boolean
  deliveries_found: number
  deliveries_repaired: number
  items_repaired: number
  details?: RepairDeliveryDetail[]
  error?: string
}

/**
 * Ferramenta de reparo (superadmin/admin): completa os itens das maletas criadas
 * pela importação Tecson revendedora (nota "Maleta importada do Tecson") que
 * foram gravados só com {product_id, quantity, selling_price} — o Termo/Romaneio
 * imprimia "—" nas colunas Produto/Código/Variação/subtotal. Reescreve APENAS
 * code/description/variation_sku/subtotal; quantity, selling_price, totais,
 * blocks_snapshot, posse e estoque ficam intocados. Idempotente. Prévia antes
 * de gravar (dry run obrigatório), mesmo padrão dos cards de limpeza.
 */
export function MaletaRepairCard({ role }: { role?: string }) {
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
        '/backend/v1/tecson/reseller-import/repair-maleta-items',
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
        <CardTitle>Reparo: itens da maleta importada do Tecson</CardTitle>
        <CardDescription>
          Completa code/description/variation_sku/subtotal dos itens das entregas com nota “Maleta
          importada do Tecson” (maleta 21 da revendedora Adriana), para o Termo imprimir Produto,
          Código, Variação e subtotal. NÃO altera quantity, selling_price, totais, blocos, posse nem
          estoque. Prévia sem gravar; executar é idempotente.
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
                ? `Prévia: ${result.deliveries_found} entrega(s) afetada(s), ${result.items_repaired} item(s) seriam corrigido(s). Nada foi gravado.`
                : `Reparo concluído: ${result.deliveries_repaired} entrega(s) atualizada(s), ${result.items_repaired} item(s) corrigido(s).`}
            </p>
            {result.details && result.details.length > 0 && (
              <div className="mt-2 space-y-2">
                {result.details.map((d) => (
                  <div key={d.delivery_id} className="rounded border bg-background/60 p-2">
                    <p className="text-xs font-medium">
                      Maleta código {d.code || d.delivery_id} · {d.items_total} item(ns){' '}
                      {d.items_repaired > 0 ? `· ${d.items_repaired} a corrigir` : '· já completos'}
                    </p>
                    <ul className="mt-1 max-h-48 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-muted-foreground">
                      {d.items.map((it, i) => (
                        <li key={it.product_id + '-' + i}>
                          {it.repaired
                            ? `${it.code || 'sem código'} · ${it.description || '—'}${
                                it.variation_sku ? ' · var: ' + it.variation_sku : ''
                              }${
                                typeof it.subtotal === 'number'
                                  ? ' · subtotal R$ ' + it.subtotal.toFixed(2)
                                  : ''
                              }`
                            : `${it.product_id || 'item'} — ${it.reason || 'mantido como está'}`}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
