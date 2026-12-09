import React from 'react'
import { createPortal } from 'react-dom'
import { Printer, X, ZoomIn, ZoomOut, AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { LabelTemplateModel } from '@/types/labels'
import { LabelContentOptions } from '@/types/labelContent'
import { Ebf23LabelArt } from '@/components/labels/Ebf23LabelArt'
import { BarcodeSvg } from '@/components/BarcodeSvg'
import { formatCurrency } from '@/lib/formatters'

export interface PrintQueueItem {
  id: string
  type: 'empty' | 'product'
  productId?: string
  code: string
  barcodeValue: string
  description: string
  fullName: string
  price: number
  quantity: number
  /** Foto do produto (v0.0.308, exibida na fila da página, não na etiqueta). */
  photo?: { url: string; alt?: string }
  /** true = registro de rascunho de OUTRO usuário (não pode apagar/editar no servidor). */
  ownedByOther?: boolean
}

export interface ManualOffsets {
  marginTop: number
  marginLeft: number
  gapHorizontal: number
  gapVertical: number
}

export const ZERO_OFFSETS: ManualOffsets = {
  marginTop: 0,
  marginLeft: 0,
  gapHorizontal: 0,
  gapVertical: 0,
}

interface LabelPrintModalProps {
  isOpen: boolean
  onClose: () => void
  template: LabelTemplateModel
  items: PrintQueueItem[]
  contentOptions: LabelContentOptions

  /** Ajustes avançados (calibração) SOMADOS aos valores-base do gabarito. */
  manualOffsets?: ManualOffsets

  /**
   * Folha de calibração (EBF23): 40 posições numeradas (linha/coluna), sem
   * dados de produto — para conferência física da impressão.
   */
  calibrationSheet?: boolean

  /**
   * Chamado quando o usuário clica em 'Imprimir Agora' (após window.print()).
   * A página usa para gravar o histórico das últimas 10 impressões
   * (labelDraftService.recordPrint). A folha de calibração NÃO registra.
   */
  onPrinted?: () => void
}

export const LabelPrintModal: React.FC<LabelPrintModalProps> = ({
  isOpen,
  onClose,
  template,
  items,
  contentOptions,
  manualOffsets = { marginTop: 0, marginLeft: 0, gapHorizontal: 0, gapVertical: 0 },
  calibrationSheet = false,
  onPrinted,
}) => {
  const [zoom, setZoom] = React.useState<number>(100)

  const { showCode, showFullName, showSellingPrice } = contentOptions

  if (!isOpen) return null

  // ---------- Fila de células ----------
  // Folha de calibração: 40 posições (2×20), SEM dados reais de produto —
  // apenas número da posição, linha, coluna e marca discreta de centro.
  // O valor vira TEXTO (não código de barras) para não imprimir barras.
  interface CalibrationCell {
    position: number
    row: number
    column: number
    key: string
  }

  const isCalibration = calibrationSheet && template.id === 'EBF23'

  let flattenedCells: Array<{
    type: 'empty' | 'product'
    code: string
    barcodeValue: string
    description: string
    fullName: string
    price: number
    key: string
  }> = []

  if (isCalibration) {
    const calibCells: Array<(typeof flattenedCells)[number]> = []
    let position = 0
    for (let row = 1; row <= template.rows; row++) {
      for (let col = 1; col <= template.columns; col++) {
        position++
        calibCells.push({
          type: 'empty',
          code: `L${row}·C${col}`,
          barcodeValue: '',
          description: `Calibração — posição ${position}`,
          fullName: '',
          price: 0,
          key: `calib-${position}`,
        })
      }
    }
    flattenedCells = calibCells
  } else {
    // 1. Expande a fila de itens respeitando:
    // - A fila chega com os mais recentes primeiro (ordem exibida na tela) e a
    //   impressão INVERTE essa ordem: o FINAL da lista sai no topo da 1ª folha.
    //   Etiquetas vazias entram no final da fila na tela e por isso imprimem nas
    //   primeiras posições da 1ª folha (reaproveitamento de folhas usadas); os
    //   produtos mais recentes imprimem por último.
    // - Cada produto se multiplica pela quantidade especificada
    const expanded: typeof flattenedCells = []
    // Impressão na ordem INVERSA à da lista (final da lista → topo do papel).
    const orderedItems = [...items].reverse()
    orderedItems.forEach((item, itemIdx) => {
      const qty = Math.max(1, Math.floor(item.quantity || 1))
      for (let i = 0; i < qty; i++) {
        expanded.push({
          type: item.type,
          code: item.code,
          barcodeValue: item.barcodeValue,
          description: item.description,
          fullName: item.fullName,
          price: item.price,
          key: `${item.id}-${itemIdx}-${i}`,
        })
      }
    })
    flattenedCells = expanded
  }

  // 2. Paginação conforme o número de etiquetas por folha do gabarito
  const labelsPerPage = template.labelsPerSheet
  const pages: Array<typeof flattenedCells> = []

  for (let i = 0; i < flattenedCells.length; i += labelsPerPage) {
    const pageCells = flattenedCells.slice(i, i + labelsPerPage)
    // Preenche com vazios no final da última página para manter a grade alinhada se necessário
    while (pageCells.length < labelsPerPage) {
      pageCells.push({
        type: 'empty',
        code: '',
        barcodeValue: '',
        description: '',
        fullName: '',
        price: 0,
        key: `pad-${i}-${pageCells.length}`,
      })
    }
    pages.push(pageCells)
  }

  // Se não houver itens, cria pelo menos 1 página
  if (pages.length === 0) {
    const emptyPage: typeof flattenedCells = []
    for (let i = 0; i < labelsPerPage; i++) {
      emptyPage.push({
        type: 'empty',
        code: '',
        barcodeValue: '',
        description: '',
        fullName: '',
        price: 0,
        key: `empty-${i}`,
      })
    }
    pages.push(emptyPage)
  }

  // Medidas reais em mm aplicadas às variáveis CSS.
  const effectiveMarginTop = template.marginTopMm + (manualOffsets.marginTop || 0)
  const effectiveMarginLeft = template.marginLeftMm + (manualOffsets.marginLeft || 0)
  const isA4349 = template.id === 'A4349'
  const isEBF23 = template.id === 'EBF23'
  // Margens do @page na impressão. A4349 v0.0.241 (geometria confirmada pelo
  // usuário contra a folha real): sup 13 / inf 14 / esq 8 / dir 8.
  // Horizontal: 8 + (7×26) + (6×2) + 8 = 210mm ✓
  // Vertical:   13 + (18×15) + 14 = 297mm ✓ (0mm entre linhas)
  // EBF23 v0.0.372 (folha CARTA 215,9 × 279,4mm — NÃO é A4), horizontal
  // RE-MEDIDO na folha física: sup 14 / esq 25 / dir ~24,9 (consequência) /
  // inf ~14,4 (consequência); etiqueta de 82mm (aba A 29 | picote | aba B 28 |
  // rabicho 25 sem arte), gap vertical 2,684 (passo 12,684mm) e gap
  // horizontal 2 (passo 84mm — coluna 1: 25→107mm, coluna 2: 109→191mm).
  //   Horizontal: 25 + (2×82) + 2 + 24,9 = 215,9mm ✓ (Carta)
  //   Vertical:   14 + (20×10) + (19×2,684) + 14,4 ≈ 279,4mm ✓ (Carta)
  const pageMarginTop = isA4349 ? 13 : effectiveMarginTop
  const pageMarginLeft = isA4349 ? 8 : effectiveMarginLeft
  const pageMarginRight = isA4349 ? 8 : isEBF23 ? 24.9 : effectiveMarginLeft
  const pageMarginBottom = isA4349 ? 14 : isEBF23 ? 14.404 : effectiveMarginTop
  const effectiveGapX = template.gapHorizontalMm + (manualOffsets.gapHorizontal || 0)
  const effectiveGapY = template.gapVerticalMm + (manualOffsets.gapVertical || 0)
  // EBF23: página Carta fixa, independente do papel que o usuário escolher —
  // o @page declara `size letter`, então o diálogo de impressão abre já
  // configurado (cabeçalho/rodapé e escala do navegador respeitam o papel).
  const isLetterPage = isEBF23 || template.sheetType === 'Carta'
  const pageSizeCss = isLetterPage ? 'letter' : 'A4'
  // Gap horizontal impresso = gap do gabarito (2mm) para a A4349: a grade
  // impressa fecha exatamente em 190mm (7×26 + 6×2) dentro dos 194mm úteis
  // (210 − 8 − 8). Sem mais compensação de +0,5mm.
  const printGapX = effectiveGapX
  // Respiro interno da arte dentro da etiqueta: A4349 v0.0.246 pede 1mm em
  // todos os lados, EXCETO a DIREITA (usuário pediu mais respiro para o
  // código de barras + número não encostarem na borda direita dos 26×15mm);
  // v0.0.265: direita aumenta de 2mm para 2,5mm. A arte (código de barras e
  // textos são fluidos, width 100% da área útil) encolhe proporcionalmente
  // com o padding maior. Antes (v0.0.241 a v0.0.245): 1mm em todos os lados.
  // Backup em src/types/labels.backup.ts. Demais gabaritos mantêm o padding.
  // EBF23 (v0.0.372, célula de 82mm): a célula NÃO tem padding — lado A,
  // picote e lado B cuidam das próprias margens internas de 1,5mm; o rabicho
  // de 25mm não imprime NADA (só ocupa o espaço de largura fixa).
  const labelInnerPadding = isA4349
    ? '1mm 2.5mm 1mm 1mm'
    : template.isJewelryTag
      ? '0mm'
      : '0.5mm 1mm'

  const handlePrint = () => {
    window.print()
    // Histórico de impressões (v0.0.306): grava APÓS abrir a janela de
    // impressão — a folha de calibração não registra.
    if (!isCalibration) onPrinted?.()
  }

  // Aviso específico EBF23: papel CARTA (não A4) na impressora.
  const printTips = (
    <span>
      <strong>Dica de impressão:</strong> Na janela de impressão do navegador, mantenha as margens
      em <strong>&quot;Padrão&quot;</strong> (as margens do gabarito são enviadas automaticamente
      para a impressora), a escala em <strong>100%</strong> e desative cabeçalhos e rodapés para o
      encaixe perfeito na folha do fabricante.
      {isEBF23 && (
        <>
          {' '}
          <strong className="text-[#E5C378]">
            EBF23: o papel CARTA (215,9 × 279,4 mm) já vem selecionado automaticamente na janela de
            impressão — mantenha margens &quot;Padrão&quot;, escala 100%, sem &quot;Ajustar à
            página&quot; e sem &quot;Reduzir páginas grandes&quot;.
          </strong>
        </>
      )}
    </span>
  )

  // O overlay vai via portal direto para <body>: na impressão, o CSS esconde com
  // display:none todo irmão do overlay (#root incluído), evitando que o conteúdo
  // da página (sidebar, tabelas) ocupe fluxo e gere páginas em branco no início.
  return createPortal(
    <div className="print-overlay fixed inset-0 z-50 flex flex-col bg-black/85 backdrop-blur-xs text-white">
      {/* Barra superior de controles (oculta na impressão) */}
      <header className="no-print shrink-0 flex flex-wrap items-center justify-between gap-4 px-6 py-3.5 bg-[#1F1D1A] border-b border-[#3D3833]">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-[#C6A664]/20 border border-[#C6A664]/40 flex items-center justify-center text-[#E5C378]">
            <Printer className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-[#F3EAD8] flex items-center gap-2">
              {isCalibration ? 'Folha de Calibração EBF23' : 'Prévia de Impressão de Etiquetas'}
              <Badge variant="outline" className="text-xs border-[#C6A664]/50 text-[#C6A664]">
                {template.label.split('—')[1]?.trim() || template.id}
              </Badge>
            </h2>
            <p className="text-xs text-[#A8A196]">
              {isCalibration ? (
                <>Folha de teste com as {pages.length * labelsPerPage} posições numeradas</>
              ) : (
                <>
                  {flattenedCells.filter((c) => c.type === 'product').length} etiquetas de produtos
                  {' • '}
                  {flattenedCells.filter((c) => c.type === 'empty').length} posições vazias •{' '}
                  {pages.length} folha(s) {template.sheetType}
                </>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          {/* Controle de Zoom da Prévia */}
          <div className="hidden sm:flex items-center bg-[#2B2723] rounded-lg border border-[#3D3833] p-1 text-xs">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(50, z - 10))}
              className="p-1.5 hover:bg-[#3D3833] rounded text-[#E5DFD5] transition-colors"
              title="Diminuir zoom"
              aria-label="Diminuir zoom da prévia"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="px-2 font-mono text-[#F3EAD8] min-w-[50px] text-center">{zoom}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(150, z + 10))}
              className="p-1.5 hover:bg-[#3D3833] rounded text-[#E5DFD5] transition-colors"
              title="Aumentar zoom"
              aria-label="Aumentar zoom da prévia"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            className="border-[#3D3833] bg-[#2B2723] text-[#E5DFD5] hover:bg-[#3D3833] hover:text-white"
          >
            <X className="h-4 w-4 mr-1.5" />
            Fechar
          </Button>

          <Button
            type="button"
            onClick={handlePrint}
            className="bg-[#C6A664] hover:bg-[#B39352] text-[#1F1D1A] font-bold shadow-md hover:scale-[1.02] transition-transform"
          >
            <Printer className="h-4 w-4 mr-1.5" />
            Imprimir Agora
          </Button>
        </div>
      </header>
      {/* Dicas para o usuário sobre configuração de impressão do navegador */}
      <div className="no-print bg-[#2A2418] border-b border-[#59441D] px-6 py-2 text-xs text-[#E5C378] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0 text-[#E5C378]" />
          <span>{printTips}</span>
        </div>
        <span className="text-[11px] opacity-75 hidden md:inline shrink-0">
          Gabarito: {template.columns} colunas × {template.rows} linhas ({template.labelWidthMm} ×{' '}
          {template.labelHeightMm} mm) · Folha: {template.sheetType} {template.sheetWidthMm} ×{' '}
          {template.sheetHeightMm} mm
        </span>
      </div>
      {/* Área da folha (ScrollView) */}
      <div className="print-scroll flex-1 overflow-auto p-4 sm:p-8 flex flex-col items-center gap-8 bg-[#12110F]">
        <div
          id="print-sheets-container"
          className="flex flex-col items-center gap-8"
          style={{
            transform: `scale(${zoom / 100})`,
            transformOrigin: 'top center',
          }}
        >
          {pages.map((pageCells, pageIndex) => (
            <div
              key={pageIndex}
              className="sheet-page bg-white text-black shadow-2xl relative select-none print:shadow-none"
              style={{
                width: `${template.sheetWidthMm}mm`,
                minWidth: `${template.sheetWidthMm}mm`,
                maxWidth: `${template.sheetWidthMm}mm`,
                height: `${template.sheetHeightMm}mm`,
                minHeight: `${template.sheetHeightMm}mm`,
                maxHeight: `${template.sheetHeightMm}mm`,
                paddingTop: `${effectiveMarginTop}mm`,
                paddingLeft: `${effectiveMarginLeft}mm`,
                boxSizing: 'border-box',
                pageBreakAfter: 'always',
                pageBreakInside: 'avoid',
              }}
            >
              {/* Grade de etiquetas da folha */}
              <div
                className="sheet-grid"
                style={{
                  display: 'grid',
                  gridTemplateColumns: `repeat(${template.columns}, ${template.labelWidthMm}mm)`,
                  gridTemplateRows: `repeat(${template.rows}, ${template.labelHeightMm}mm)`,
                  columnGap: `${effectiveGapX}mm`,
                  rowGap: `${effectiveGapY}mm`,
                  width: 'fit-content',
                }}
              >
                {pageCells.map((cell) => {
                  const isEmpty = cell.type === 'empty'

                  return (
                    <div
                      key={cell.key}
                      className="label-item-box flex flex-col items-center justify-between overflow-hidden relative"
                      style={{
                        width: `${template.labelWidthMm}mm`,
                        height: `${template.labelHeightMm}mm`,
                        boxSizing: 'border-box',
                        padding: labelInnerPadding,
                      }}
                    >
                      {/* Borda sutil apenas na prévia na tela, invisível na impressão */}
                      <div className="label-guide-border absolute inset-0 pointer-events-none border border-dashed border-[#d1d5db] print:hidden" />

                      {isCalibration ? (
                        /* ---------- CÉLULA DA FOLHA DE CALIBRAÇÃO ----------
                           Número da posição + linha/coluna + marca de centro.
                           Nenhum dado de produto, nenhum código de barras.
                           Bordas finas só na PRÉVIA (calib-guide), como nas
                           etiquetas reais; na impressão sai o texto puro nos
                           cantos e a marca de centro, conferindo posição. */
                        <div className="w-full h-full relative flex flex-col items-center justify-between py-[0.5mm]">
                          <div className="w-full flex justify-between px-[1mm] text-[6.5px] font-mono leading-none text-black">
                            <span>#{cell.code}</span>
                            <span>{cell.description.replace('Calibração — ', '')}</span>
                          </div>
                          {/* Marca discreta de centro (cruz) — impressa, para
                              conferir o centro físico da etiqueta */}
                          <div
                            aria-hidden="true"
                            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-black leading-none text-[8px]"
                          >
                            +
                          </div>
                          <div className="w-full flex justify-end px-[1mm] text-[6px] font-mono leading-none text-gray-500">
                            <span className="print:hidden">82 × 10 mm</span>
                          </div>
                        </div>
                      ) : isEmpty ? (
                        <div className="w-full h-full flex items-center justify-center">
                          <span className="text-[7.5px] font-mono text-[#9ca3af] uppercase tracking-wider print:hidden">
                            [ Vazia ]
                          </span>
                        </div>
                      ) : template.isJewelryTag ? (
                        /* Arte EBF23 v0.0.372 (82×10mm) — medida na folha física:
                           lado A 29mm | picote | lado B 28mm | rabicho 25mm SEM
                           arte. LADOS IGUAIS: A e B recebem o MESMO layout
                           (Ebf23LabelArt), cada um com margem interna de 1,5mm.
                           Em cima o código de barras; embaixo o nome (categorias
                           + descrição); na linha de baixo, à esquerda o código
                           numérico (NÃO o SKU) e à direita o valor. Cada elemento
                           só aparece se o usuário o marcou nas opções de
                           impressão. O picote NÃO imprime nada (linha só na tela);
                           o rabicho fica totalmente em branco. */
                        <div className="w-full h-full flex items-stretch font-sans text-black">
                          {/* Lado A (29mm) */}
                          <div
                            className="h-full min-w-0 overflow-hidden flex flex-col justify-center"
                            style={{ width: '29mm', padding: '1.5mm' }}
                          >
                            <Ebf23LabelArt
                              barcodeValue={cell.barcodeValue}
                              code={cell.code}
                              fullName={cell.fullName}
                              price={cell.price}
                              showCode={showCode}
                              showFullName={showFullName}
                              showSellingPrice={showSellingPrice}
                            />
                          </div>

                          {/* Picote (linha pontilhada vertical) — guia de dobra:
                               visível na tela, SEM impressão (o espaço de 1mm
                               permanece para o lado B não mudar de posição). */}
                          <div
                            aria-hidden="true"
                            className="h-full shrink-0 border-l border-dotted border-gray-600 print:border-l-0"
                            style={{ width: '1mm' }}
                          />

                          {/* Lado B (28mm) — MESMO layout do lado A. Antes (v0.0.373)
                              a arte começava em 0,5mm e terminava em 26,5mm. Agora
                              começa em -0,5mm (1mm mais à esquerda, sobre o picote
                              não impresso) e termina em 25,5mm (+1mm de margem à
                              direita), mantendo os 26mm de largura da arte. */}
                          <div
                            className="h-full min-w-0 flex flex-col justify-center"
                            style={{ width: '28mm', padding: '1.5mm 2.5mm 1.5mm 0mm' }}
                          >
                            <div
                              className="h-full overflow-hidden flex flex-col justify-center"
                              style={{ width: '26mm', marginLeft: '-0.5mm' }}
                            >
                              <Ebf23LabelArt
                                barcodeValue={cell.barcodeValue}
                                code={cell.code}
                                fullName={cell.fullName}
                                price={cell.price}
                                showCode={showCode}
                                showFullName={showFullName}
                                showSellingPrice={showSellingPrice}
                              />
                            </div>
                          </div>

                          {/* Rabicho (25mm) — SEM arte, não imprime nada */}
                          <div
                            aria-hidden="true"
                            className="h-full shrink-0"
                            style={{ width: '25mm' }}
                          />
                        </div>
                      ) : (
                        /* Layout padrão (6187, A4349, A4351) */
                        <div className="w-full h-full flex flex-col items-center justify-between text-center overflow-hidden leading-tight font-sans">
                          {/* Nome completo (categoria + nome) opcional */}
                          {showFullName && (
                            <span className="w-full truncate text-[6.5px] text-gray-800 leading-tight pt-[0.2mm]">
                              {cell.fullName}
                            </span>
                          )}

                          {/* Código de barras ocupando o corpo principal da etiqueta,
                              com o texto legível do código embaixo (sem foto) */}
                          <div className="w-full flex-1 flex flex-col items-center justify-center min-h-0 overflow-hidden py-[0.3mm]">
                            <div className="w-full flex-1 min-h-0">
                              <BarcodeSvg value={cell.barcodeValue} height={28} showText={false} />
                            </div>
                            {showCode && (
                              <span className="font-mono font-bold tracking-tight text-[7.5px] mt-[0.2mm]">
                                {cell.barcodeValue}
                              </span>
                            )}
                          </div>

                          {/* Linha inferior: código numérico (NÃO o SKU, v0.0.372)
                              + Preço opcional. O código entra em negrito e grande,
                              exatamente onde a SKU E-commerce aparecia antes. */}
                          <div className="w-full flex items-center justify-between px-0.5 text-[7px] font-semibold mt-[0.2mm]">
                            {cell.code ? (
                              <span className="font-mono font-bold text-[8px] text-black tracking-tight">
                                {cell.code}
                              </span>
                            ) : (
                              <span />
                            )}

                            {showSellingPrice && cell.price > 0 && (
                              <span className="font-bold text-[7px] text-black">
                                {formatCurrency(cell.price)}
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      {/* Estilos dedicados para impressão limpa em folhas pautadas */}
      <style>{`
      @media print {
        html,
        body {
          height: auto !important;
          min-height: 0 !important;
          overflow: visible !important;
          background: #ffffff !important;
          margin: 0 !important;
          padding: 0 !important;
        }
        /* Remove do fluxo impresso TUDO que não for o overlay do modal.
           visibility:hidden mantinha o espaço ocupado (páginas em branco);
           display:none tira os elementos do layout de vez. O overlay é filho
           direto de <body> (portal), então #root e demais irmãos somem. */
        body > *:not(.print-overlay) {
          display: none !important;
        }
        /* O overlay fixed do modal vira bloco estático na impressão: elementos
           fixed repetem a prévia em TODAS as páginas impressas
           (bug das folhas idênticas) */
        .print-overlay {
          position: static !important;
          inset: auto !important;
          z-index: auto !important;
          display: block !important;
          background: transparent !important;
          backdrop-filter: none !important;
          overflow: visible !important;
        }
        /* Área de rolagem da tela não pode cortar a folha na impressão */
        .print-scroll {
          overflow: visible !important;
          max-height: none !important;
          padding: 0 !important;
          display: block !important;
        }
        #print-sheets-container {
          position: static !important;
          margin: 0 !important;
          padding: 0 !important;
          transform: none !important;
          background: transparent !important;
          display: block !important;
        }
        #print-sheets-container .sheet-page {
          box-shadow: none !important;
          margin: 0 !important;
          /* As margens do gabarito ficam no @page (aplicadas pela impressora);
             na impressão a folha vira apenas a grade de etiquetas, sem padding
             e sem o tamanho fixo da prévia em tela (não duplica margem). */
          width: auto !important;
          min-width: 0 !important;
          max-width: none !important;
          height: auto !important;
          min-height: 0 !important;
          max-height: none !important;
          padding: 0 !important;
          page-break-after: always !important;
          break-after: page !important;
          overflow: hidden !important;
          -webkit-print-color-adjust: exact !important;
          print-color-adjust: exact !important;
        }
        /* A última folha não pode gerar uma página em branco extra */
        #print-sheets-container .sheet-page:last-child {
          page-break-after: auto !important;
          break-after: auto !important;
        }
        .no-print {
          display: none !important;
        }
        .label-guide-border {
          display: none !important;
        }
        /* A4349 v0.0.241: gap horizontal da impressão = gabarito (2mm), sem a
           compensação de +0,5mm das versões anteriores. A prévia em tela
           continua com o gap do template para não alterar a visualização. */
        #print-sheets-container .sheet-grid {
          ${isA4349 ? `column-gap: ${printGapX}mm !important;` : ''}
        }
      @page {
          /* v0.0.371: papel fixo por gabarito — EBF23/Carta declara size letter
             e o diálogo de impressão abre JÁ no papel Carta, sem ajuste manual. */
          size: ${pageSizeCss} portrait;
          /* O navegador aplica estas margens quando a opção de margens fica em
             "Padrão". A4349 v0.0.241, geometria confirmada pelo usuário contra a
             folha real: sup 13 / inf 14 / esq 8 / dir 8.
             Horizontal: 8 + (7×26) + (6×2) + 8 = 210mm.
             Vertical: 13 + (18×15) + 14 = 297mm (0mm entre linhas).
             EBF23 v0.0.372 (Carta): sup 14 / esq 25 / dir ~24,9 (consequência)
             / inf ~14,4 (consequência do passo 12,684mm). */
          margin: ${pageMarginTop}mm ${pageMarginRight}mm ${pageMarginBottom}mm ${pageMarginLeft}mm !important;
        }
      }
    `}</style>
    </div>,
    document.body,
  )
}
