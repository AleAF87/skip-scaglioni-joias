import React, { useEffect, useRef, useState } from 'react'
import { Printer, X, RotateCcw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { AppSettings } from '@/types'
import { formatCurrency, formatDateTime, formatPhone } from '@/lib/formatters'
import { valorPorExtenso } from '@/lib/numberToWords'
import { companySettingsService } from '@/services/companySettingsService'
import { LOGO_ICON_URL } from '@/constants/branding'

/**
 * v0.0.419 — Impressão Romaneio/Termo da DEVOLUÇÃO e do ACERTO (Bloco C3).
 * Mesmo layout visual do Romaneio/Termo da entrega de maleta
 * (DeliveryConsignmentTermModal, v0.0.391): cabeçalho da empresa, tabela de
 * peças com foto, texto de responsabilidade (editável, não persistido aqui),
 * totais e assinaturas — com os dados da devolução/acerto, agrupados por
 * destino, com subtotal por grupo e resumo financeiro.
 */

export interface DevolutionPrintRow {
  code: string
  description: string
  variacao?: string | null
  qty: number
  unitPrice: number
  value: number
  photo?: string | null
  /** Chave estável para o React (key composta quando não há código). */
  rowKey?: string
}

export interface DevolutionPrintGroup {
  label: string
  /** Classe de destaque do subtotal (ex.: text-emerald-700). */
  valueClass?: string
  rows: DevolutionPrintRow[]
}

/** Destaque grande no resumo financeiro da impressão (v0.0.423). */
export interface DevolutionPrintHighlights {
  label: string
  value: string
}

export interface DevolutionPrintModel {
  /** Título impresso abaixo do cabeçalho. */
  documentTitle: string
  code: string
  dateLabel: string
  resellerName: string
  resellerDocument?: string
  resellerPhone?: string
  resellerCity?: string
  resellerState?: string
  deadlineLabel?: string
  groups: DevolutionPrintGroup[]
  /** Linhas do resumo financeiro (ex.: Total do acerto / pago / saldo). */
  financeLines: Array<{ label: string; value: string; highlight?: boolean }>
  /** Maletas de origem cobertas (v0.0.423), ex.: "26, 27" — vazio oculta a linha. */
  coveredBagsLabel?: string
  /** Destaques grandes do resumo (v0.0.423): comissão, total e lucro. */
  highlights?: DevolutionPrintHighlights[]
  termText?: string
}

const DEFAULT_TERM_TEXT = `Eu, portador(a) dos dados pessoais identificados nesta via, declaro que as peças relacionadas acima foram devolvidas/extraviadas conforme discriminado, em conferência realizada na empresa acima identificada, concordando com as quantidades e valores apresentados.

Declaro estar ciente de que os valores pendentes (peças vendidas e/ou extraviadas cobradas) serão acertados financeiramente com a empresa, nos prazos combinados, permanecendo como responsabilidade minha até a quitação total.`

/**
 * Mecânica de impressão idêntica à do termo da maleta (CSS de impressão apenas
 * — o conteúdo do documento não é alterado). O modal é renderizado INLINE
 * (não em portal no <body>), então: o overlay fixed e o painel com max-h/
 * overflow viram fluxo normal de página (um elemento fixed é preso a uma
 * única folha e o navegador corta tudo que excede a primeira página) e tudo
 * que NÃO faz parte do documento é removido do layout impresso via :has(),
 * preservando apenas os ancestrais do documento e o documento em si. Sem
 * suporte a :has(), a regra é ignorada e nada quebra (degradado, como antes).
 */
const DEVOLUTION_PRINT_CSS = `
@media print {
  html, body {
    height: auto !important;
    min-height: 0 !important;
    overflow: visible !important;
    background: #ffffff !important;
  }
  /* Fora do documento: fora do layout impresso (display:none, não
     visibility, que deixaria espaço em branco nas folhas). */
  body *:not(:has(#devolution-print-area)):not(:is(#devolution-print-area, #devolution-print-area *)) {
    display: none !important;
  }
  /* Ancestrais do documento: saem de position fixed/sticky e de qualquer
     altura/rolagem da tela para o A4 paginar naturalmente. Fundo claro. */
  body :has(#devolution-print-area) {
    position: static !important;
    display: block !important;
    overflow: visible !important;
    height: auto !important;
    min-height: 0 !important;
    max-height: none !important;
    background: #ffffff !important;
  }
  #devolution-print-area {
    position: static !important;
    overflow: visible !important;
    max-height: none !important;
  }
}
`

interface DevolutionPrintModalProps {
  model: DevolutionPrintModel | null
  isOpen: boolean
  onClose: () => void
}

const r2 = (v: number) => Math.round(v * 100) / 100

function useEscapeToClose(isOpen: boolean, onClose: () => void, skip: boolean) {
  useEffect(() => {
    if (!isOpen || skip) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [isOpen, onClose, skip])
}

export const DevolutionPrintModal: React.FC<DevolutionPrintModalProps> = ({
  model,
  isOpen,
  onClose,
}) => {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [termText, setTermText] = useState(DEFAULT_TERM_TEXT)
  const [printing, setPrinting] = useState(false)
  const skipCloseOnPrintRef = useRef(false)

  useEscapeToClose(isOpen, onClose, printing)

  useEffect(() => {
    if (!isOpen) return
    let cancelled = false
    setTermText(model?.termText || DEFAULT_TERM_TEXT)
    companySettingsService
      .getSettings()
      .then((s) => {
        if (!cancelled) setSettings(s)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isOpen, model])

  useEffect(() => {
    return () => {
      document.body.style.removeProperty('overflow')
    }
  }, [])

  if (!isOpen || !model) return null

  const groups = model.groups || []
  const totalRows = groups.reduce((acc, g) => acc + g.rows.length, 0)
  const totalQty = groups.reduce((acc, g) => acc + g.rows.reduce((a, r) => a + (r.qty || 0), 0), 0)
  const totalValue = r2(
    groups.reduce((acc, g) => acc + g.rows.reduce((a, r) => a + (r.value || 0), 0), 0),
  )

  const handlePrint = async () => {
    if (printing) return
    setPrinting(true)
    skipCloseOnPrintRef.current = true
    try {
      document.body.style.setProperty('overflow', 'hidden')
      await new Promise((r) => setTimeout(r, 80))
      window.print()
      await new Promise((r) => setTimeout(r, 150))
    } finally {
      document.body.style.removeProperty('overflow')
      setPrinting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-[#2D2A26]/60 backdrop-blur-xs overflow-y-auto print:p-0 print:bg-white print:static print:inset-auto print:overflow-visible"
      role="dialog"
      aria-modal="true"
      aria-label="Romaneio e Termo de Responsabilidade da Devolução"
    >
      <style>{DEVOLUTION_PRINT_CSS}</style>
      <div className="relative w-full max-w-4xl bg-white rounded-2xl shadow-2xl border border-[#E5DFD5] overflow-hidden flex flex-col max-h-[92dvh] print:max-w-none print:max-h-none print:shadow-none print:border-none print:rounded-none print:m-0 print:static print:overflow-visible">
        {/* Header bar (somente tela) */}
        <div className="px-5 py-4 border-b border-[#E5DFD5] flex items-center justify-between bg-[#FDFBF7] print:hidden">
          <div className="flex items-center gap-2 text-[#7A5C2E]">
            <RotateCcw className="h-5 w-5" />
            <h2 className="font-serif font-bold text-lg text-[#2D2A26]">
              Romaneio da Devolução / Acerto
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handlePrint}
              className="border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] text-xs flex items-center gap-1.5"
            >
              <Printer className="h-3.5 w-3.5" />
              Imprimir / Salvar como PDF
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label="Fechar"
              className="text-[#6B655E] h-8 w-8 rounded-lg"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Corpo imprimível A4 retrato — mesmo layout do termo da maleta */}
        <div className="overflow-y-auto p-4 sm:p-6 bg-[#F7F4EE] print:overflow-visible print:p-0 print:bg-white">
          <div
            id="devolution-print-area"
            className="mx-auto bg-white text-[#2D2A26] shadow print:shadow-none w-full max-w-[820px] print:max-w-none px-6 py-8 sm:px-10 sm:py-12 print:px-0 print:py-0"
          >
            {/* Nome da revendedora: grande e centralizado no topo da primeira página */}
            {model.resellerName && (
              <h2
                className="text-center font-serif font-bold text-2xl sm:text-3xl print:text-3xl leading-tight text-[#2D2A26] mb-4 print:mb-5 break-inside-avoid"
                aria-label={`Revendedora: ${model.resellerName}`}
              >
                {model.resellerName}
              </h2>
            )}
            {/* Cabeçalho da empresa */}
            <div className="flex items-start justify-between gap-4 border-b-2 border-[#7A5C2E] pb-4">
              <div className="flex items-start gap-3">
                <img
                  src={LOGO_ICON_URL}
                  alt="Logotipo da empresa"
                  width={48}
                  height={48}
                  className="h-12 w-12 object-contain rounded-lg border border-[#E5DFD5] bg-white p-1"
                />
                <div>
                  <p className="font-serif text-lg font-bold leading-tight text-[#2D2A26]">
                    {settings?.company_trade_name || 'Scaglioni Joias'}
                  </p>
                  {settings?.company_legal_name && (
                    <p className="text-[11px] text-[#6B655E]">{settings.company_legal_name}</p>
                  )}
                  {settings?.company_cnpj && (
                    <p className="text-[11px] text-[#6B655E]">CNPJ: {settings.company_cnpj}</p>
                  )}
                  <p className="text-[11px] text-[#6B655E]">
                    {[settings?.company_address_city, settings?.company_address_state]
                      .filter(Boolean)
                      .join(' / ')}
                  </p>
                  <p className="text-[11px] text-[#6B655E]">
                    {[settings?.company_phone, settings?.company_email].filter(Boolean).join(' • ')}
                  </p>
                </div>
              </div>
              <div className="text-right shrink-0">
                <p className="text-[10px] uppercase tracking-widest text-[#7A5C2E] font-semibold">
                  Romaneio
                </p>
                <p className="font-mono text-sm font-bold text-[#2D2A26]">{model.code || '—'}</p>
                <p className="text-[11px] text-[#6B655E]">Data: {model.dateLabel}</p>
              </div>
            </div>

            {/* Título */}
            <h1 className="text-center font-serif text-base font-bold uppercase tracking-wide text-[#2D2A26] mt-5">
              {model.documentTitle}
            </h1>

            {/* Dados da revendedora */}
            <div className="mt-4 text-[12px] leading-relaxed">
              <p>
                <span className="font-semibold text-[#7A5C2E]">Revendedora:</span>{' '}
                <span className="font-bold">{model.resellerName || '—'}</span>
                {model.resellerDocument && (
                  <>
                    {' '}
                    • <span className="text-[#6B655E]">CPF/CNPJ:</span> {model.resellerDocument}
                  </>
                )}
                {model.resellerPhone && (
                  <>
                    {' '}
                    • <span className="text-[#6B655E]">Tel:</span>{' '}
                    {formatPhone(model.resellerPhone)}
                  </>
                )}
              </p>
              {model.deadlineLabel && (
                <p>
                  <span className="font-semibold text-[#7A5C2E]">Prazo de devolução:</span>{' '}
                  <span className="font-bold">{model.deadlineLabel}</span>
                </p>
              )}
              {(model.resellerCity || model.resellerState) && (
                <p>
                  <span className="text-[#6B655E]">Cidade/UF:</span>{' '}
                  {[model.resellerCity, model.resellerState].filter(Boolean).join('/')}
                </p>
              )}
            </div>

            {/* Tabelas por grupo de destino (subtotal por grupo) */}
            {groups.map((group, gIdx) => {
              const gQty = group.rows.reduce((a, r) => a + (r.qty || 0), 0)
              const gValue = r2(group.rows.reduce((a, r) => a + (r.value || 0), 0))
              return (
                <div key={`${group.label}-${gIdx}`} className="mt-5 print:mt-4">
                  <div className="flex items-center justify-between gap-2 border-b border-[#7A5C2E]/40 pb-1 mb-1">
                    <p className="text-[10px] uppercase tracking-widest text-[#7A5C2E] font-bold bg-[#FDFBF7] px-1">
                      {group.label}
                    </p>
                    <p className={`text-[11px] font-bold ${group.valueClass || 'text-[#2D2A26]'}`}>
                      {gQty} peça(s) · {formatCurrency(gValue)}
                    </p>
                  </div>
                  <table className="w-full text-[11px] border-collapse border border-[#E5DFD5]">
                    <thead className="print:table-header-group bg-[#F3EAD8] text-[#7A5C2E]">
                      <tr className="border-b border-[#E5DFD5]">
                        <th className="p-2 text-center w-[52px]">Foto</th>
                        <th className="p-2 text-left">Produto</th>
                        <th className="p-2 text-left">Código</th>
                        <th className="p-2 text-left">Variação</th>
                        <th className="p-2 text-center">Qtde</th>
                        <th className="p-2 text-right">Vlr unit.</th>
                        <th className="p-2 text-right">Subtotal</th>
                        <th className="p-2 text-center w-12">Conferido</th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.rows.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="p-3 text-center text-[#6B655E]">
                            Nenhuma peça neste destino.
                          </td>
                        </tr>
                      ) : (
                        group.rows.map((row, idx) => (
                          <tr
                            key={row.rowKey || `${row.code || 'item'}-${row.variacao || ''}-${idx}`}
                            className="border-b border-[#E5DFD5] break-inside-avoid"
                          >
                            <td className="p-1.5 text-center align-middle">
                              {row.photo ? (
                                <img
                                  src={row.photo}
                                  alt={row.description || 'Peça'}
                                  width={36}
                                  height={36}
                                  loading="lazy"
                                  className="w-9 h-9 object-cover rounded border border-[#E5DFD5] mx-auto bg-white"
                                />
                              ) : (
                                <span className="text-[9px] text-[#B0A99E] italic">Sem foto</span>
                              )}
                            </td>
                            <td className="p-2 font-medium align-middle">
                              {row.description || '—'}
                            </td>
                            <td className="p-2 font-mono align-middle">{row.code || '—'}</td>
                            <td className="p-2 align-middle">{row.variacao || '—'}</td>
                            <td className="p-2 text-center align-middle font-semibold">
                              {row.qty}
                            </td>
                            <td className="p-2 text-right align-middle">
                              {formatCurrency(row.unitPrice)}
                            </td>
                            <td className="p-2 text-right align-middle font-semibold">
                              {formatCurrency(row.value)}
                            </td>
                            <td className="p-2 text-center align-middle text-base text-[#7A5C2E]">
                              ☐
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )
            })}
            {totalRows === 0 && (
              <p className="mt-5 p-3 text-center text-[11px] text-[#6B655E] border border-[#E5DFD5] rounded-lg bg-[#FDFBF7]">
                Nenhuma peça registrada neste documento.
              </p>
            )}

            {/* Resumo financeiro */}
            {(model.financeLines.length > 0 || model.coveredBagsLabel) && (
              <div className="mt-5 print:mt-4 text-[12px] break-inside-avoid border border-[#E5DFD5] rounded-lg bg-[#FDFBF7] p-3 space-y-1">
                <p className="font-semibold uppercase tracking-wide text-[#7A5C2E] text-[10px] mb-1">
                  Resumo financeiro
                </p>
                {/* Destaques grandes: comissão %, total do acerto e lucro (v0.0.423) */}
                {model.highlights && model.highlights.length > 0 && (
                  <div className="flex flex-wrap gap-x-8 gap-y-2 py-1 mb-1">
                    {model.highlights.map((hl, idx) => (
                      <div key={`${hl.label}-${idx}`}>
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-[#7A5C2E]">
                          {hl.label}
                        </p>
                        <p className="font-serif text-xl font-bold text-[#2D2A26] leading-tight">
                          {hl.value}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
                {model.financeLines.map((line, idx) => (
                  <p key={`${line.label}-${idx}`}>
                    <span className="font-semibold text-[#7A5C2E]">{line.label}:</span>{' '}
                    <span
                      className={`font-bold text-sm ${
                        line.highlight ? 'text-[#7A5C2E]' : 'text-[#2D2A26]'
                      }`}
                    >
                      {line.value}
                    </span>
                  </p>
                ))}
                {model.coveredBagsLabel && (
                  <p>
                    <span className="font-semibold text-[#7A5C2E]">Maletas cobertas:</span>{' '}
                    <span className="font-bold text-[#2D2A26]">{model.coveredBagsLabel}</span>
                  </p>
                )}
              </div>
            )}

            {/* Texto de responsabilidade EDITÁVEL (não é persistido aqui) */}
            <div className="mt-5 print:mt-4">
              <p className="text-[11px] font-semibold text-[#7A5C2E] uppercase tracking-wide print:hidden">
                Texto de responsabilidade (editável)
              </p>
              <Textarea
                id="devolution-term-text-area"
                value={termText}
                onChange={(e) => setTermText(e.target.value)}
                rows={6}
                aria-label="Texto de responsabilidade do romaneio"
                className="mt-1 min-h-[120px] text-[12px] leading-relaxed bg-white border-[#E5DFD5] resize-y print:hidden"
              />
              <div className="hidden print:block whitespace-pre-wrap text-[11.5px] leading-relaxed text-[#2D2A26] mt-3 border-t border-[#E5DFD5] pt-3 break-inside-avoid">
                {termText}
              </div>
            </div>

            {/* Rodapé: totais */}
            <div className="mt-5 print:mt-4 grid grid-cols-1 gap-1 text-[12px] break-inside-avoid bg-[#FDFBF7] p-3 rounded-lg border border-[#E5DFD5]">
              <p>
                <span className="font-semibold text-[#7A5C2E]">Total de tipos:</span>{' '}
                <span className="font-bold">{totalRows}</span>
              </p>
              <p>
                <span className="font-semibold text-[#7A5C2E]">Total de peças:</span>{' '}
                <span className="font-bold">{totalQty}</span>
              </p>
              <p>
                <span className="font-semibold text-[#7A5C2E]">Valor total:</span>{' '}
                <span className="font-bold text-sm text-[#7A5C2E]">
                  {formatCurrency(totalValue)}
                </span>
              </p>
              <p className="text-[11.5px] text-[#2D2A26]">
                <span className="font-semibold text-[#7A5C2E]">Valor por extenso:</span>{' '}
                {valorPorExtenso(totalValue)}
              </p>
            </div>

            {/* Assinaturas */}
            <div className="mt-8 print:mt-6 grid grid-cols-1 sm:grid-cols-2 gap-8 break-inside-avoid">
              {/* Assinatura da revendedora */}
              <div className="flex flex-col items-center justify-end">
                <div className="h-14" />
                <div className="w-full border-t border-[#2D2A26] pt-1 mt-0.5 text-center">
                  <p className="text-[11px] font-bold text-[#2D2A26]">
                    {model.resellerName || 'Assinatura da revendedora'}
                  </p>
                </div>
              </div>

              {/* Assinatura da empresa */}
              <div className="flex flex-col items-center justify-end">
                <div className="h-14" />
                <div className="w-full border-t border-[#2D2A26] pt-1 mt-0.5 text-center">
                  <p className="text-[11px] font-bold text-[#2D2A26]">Scaglioni Joias</p>
                </div>
              </div>
            </div>

            <p className="mt-6 text-center text-[10px] text-[#6B655E]">
              Documento gerado pelo sistema Scaglioni Joias — {model.code || 'Devolução'}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
