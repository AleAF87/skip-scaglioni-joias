import type { ReactNode } from 'react'
import { AlertTriangle, Package, RotateCcw, ShoppingBag } from 'lucide-react'

import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { formatCurrency } from '@/lib/formatters'

/**
 * Tabelas da Devolução de revendedora (Parte 1): uma por destino — maleta
 * (pendentes), devolvidos, vendidas e extraviado. Cada linha tem botões de
 * REMANEJAMENTO para cada um dos outros destinos (correção de inclusão errada);
 * em "extraviado" há ainda a escolha cobrar / não cobrar.
 */

export interface DevolutionRow {
  key: string
  productId: string
  code: string
  description: string
  variacao?: string
  variationId?: string
  barcode?: string
  photo: string | null
  /** Preço de venda gravado na maleta que entregou a peça (nunca preço atual). */
  price: number
  qty: number
  origin: 'posse' | 'pdv'
  saleIds: string[]
  /** Só na tabela de extraviados: cobrar valor integral ou não cobrar. */
  charged?: boolean
}

export type DevolutionBucket = 'bag' | 'devolvidos' | 'vendidas' | 'extraviado'

export const DEVOLUTION_BUCKET_LABEL: Record<DevolutionBucket, string> = {
  bag: 'Maleta',
  devolvidos: 'Devolver',
  vendidas: 'Vendido',
  extraviado: 'Extraviado',
}

function actionIcon(bucket: DevolutionBucket): ReactNode {
  if (bucket === 'bag') return <Package className="h-3.5 w-3.5" />
  if (bucket === 'devolvidos') return <RotateCcw className="h-3.5 w-3.5" />
  if (bucket === 'vendidas') return <ShoppingBag className="h-3.5 w-3.5" />
  return <AlertTriangle className="h-3.5 w-3.5" />
}

interface DevolutionTableProps {
  title: string
  subtitle?: string
  badge?: ReactNode
  bucket: DevolutionBucket
  rows: DevolutionRow[]
  onMove: (from: DevolutionBucket, key: string, to: DevolutionBucket) => void
  onToggleCharge?: (key: string) => void
  emptyText: string
  /** Ordem dos destinos nos botões de remanejamento (o próprio destino sai). */
  moveOrder?: DevolutionBucket[]
}

export function DevolutionTable({
  title,
  subtitle,
  badge,
  bucket,
  rows,
  onMove,
  onToggleCharge,
  emptyText,
  moveOrder,
}: DevolutionTableProps) {
  const targets = (moveOrder || (['bag', 'devolvidos', 'vendidas', 'extraviado'] as const)).filter(
    (b) => b !== bucket,
  )

  return (
    <Card className="border-[#E5DFD5] bg-white">
      <CardHeader className="pb-3 border-b border-[#E5DFD5] bg-[#FDFBF7]">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-serif text-sm font-bold text-[#2D2A26]">{title}</h3>
          {badge}
        </div>
        {subtitle ? <p className="text-[11px] text-[#6B655E] mt-1">{subtitle}</p> : null}
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
          <table className="w-full text-xs text-left">
            <thead className="sticky top-0 bg-[#F3EAD8]/70 text-[#7A5C2E] z-10">
              <tr>
                <th className="p-2 font-bold w-12">Foto</th>
                <th className="p-2 font-bold">Código</th>
                <th className="p-2 font-bold">Peça</th>
                <th className="p-2 font-bold text-center w-14">Qtd</th>
                <th className="p-2 font-bold text-right w-24">Preço maleta</th>
                {bucket === 'extraviado' ? <th className="p-2 font-bold w-40">Cobrança</th> : null}
                <th className="p-2 font-bold w-36">Mover</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5DFD5]">
              {rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={bucket === 'extraviado' ? 7 : 6}
                    className="p-5 text-center text-[#8C8275]"
                  >
                    {emptyText}
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr key={row.key} className="hover:bg-[#FDFBF7]">
                    <td className="p-2">
                      <span className="block h-10 w-10 rounded-lg overflow-hidden border border-[#E5DFD5] bg-[#FDFBF7] shrink-0">
                        {row.photo ? (
                          <img
                            src={row.photo}
                            alt={row.description || 'Peça'}
                            width={40}
                            height={40}
                            className="h-full w-full object-cover"
                            loading="lazy"
                          />
                        ) : (
                          <span className="h-full w-full flex items-center justify-center">
                            <Package className="h-4 w-4 text-[#C6A664]" aria-hidden="true" />
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="p-2 font-mono font-bold text-[#7A5C2E] whitespace-nowrap">
                      {row.code || '—'}
                    </td>
                    <td className="p-2">
                      <span className="font-semibold text-[#2D2A26]">
                        {row.description || 'Joia'}
                      </span>
                      {row.variacao ? (
                        <span className="text-[#6B655E]"> · {row.variacao}</span>
                      ) : null}
                      {row.origin === 'pdv' ? (
                        <span className="ml-2 text-[10px] font-bold text-emerald-800 bg-emerald-100 px-1.5 py-0.5 rounded">
                          PDV
                        </span>
                      ) : null}
                    </td>
                    <td className="p-2 text-center font-bold text-[#2D2A26]">{row.qty}</td>
                    <td className="p-2 text-right whitespace-nowrap text-[#2D2A26]">
                      {formatCurrency(row.price)}
                    </td>
                    {bucket === 'extraviado' ? (
                      <td className="p-2">
                        <div className="flex items-center gap-1">
                          <Button
                            type="button"
                            size="sm"
                            variant={row.charged ? 'default' : 'outline'}
                            aria-pressed={!!row.charged}
                            aria-label={`Cobrar valor integral de ${row.code}`}
                            onClick={() => onToggleCharge?.(row.key)}
                            className="h-7 px-2 text-[10px] bg-[#7A5C2E] hover:bg-[#634923] text-white data-[state=outline]:text-[#7A5C2E] border-[#C6A664]"
                          >
                            Cobrar
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant={row.charged ? 'outline' : 'default'}
                            aria-pressed={!row.charged}
                            aria-label={`Não cobrar ${row.code}`}
                            onClick={() => onToggleCharge?.(row.key)}
                            className="h-7 px-2 text-[10px] bg-[#8C8275] hover:bg-[#6B655E] text-white border-[#C6A664]"
                          >
                            Não cobrar
                          </Button>
                        </div>
                      </td>
                    ) : null}
                    <td className="p-2">
                      <div className="flex items-center gap-1 flex-wrap">
                        {targets.map((to) => (
                          <Button
                            key={to}
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={bucket === 'bag' && to === 'bag'}
                            aria-label={`Mover ${row.code} para ${DEVOLUTION_BUCKET_LABEL[to]}`}
                            title={`Mover para ${DEVOLUTION_BUCKET_LABEL[to]}`}
                            onClick={() => onMove(bucket, row.key, to)}
                            className="h-7 px-2 text-[10px] border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8]"
                          >
                            {actionIcon(to)}
                            <span className="ml-1 hidden xl:inline">
                              {DEVOLUTION_BUCKET_LABEL[to]}
                            </span>
                          </Button>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  )
}
