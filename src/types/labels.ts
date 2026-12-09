export interface LabelTemplateModel {
  id: string
  label: string
  description: string
  sheetType: 'A4' | 'Carta'
  sheetWidthMm: number
  sheetHeightMm: number
  labelsPerSheet: number
  columns: number
  rows: number
  labelWidthMm: number
  labelHeightMm: number
  marginTopMm: number
  marginLeftMm: number
  gapHorizontalMm: number
  gapVerticalMm: number
  isJewelryTag?: boolean // Ex: EBF23 etiqueta anel/óculos
}

export const LABEL_TEMPLATES: Record<string, LabelTemplateModel> = {
  '6187': {
    id: '6187',
    label: 'A4 — Pimaco/Maxprint 6187 — 80 etiquetas por folha',
    description: '4 colunas × 20 linhas | 44,45 × 12,7 mm',
    sheetType: 'Carta',
    // Folha formato Carta/A4 padrão compatível: Carta 215.9 x 279.4 mm
    sheetWidthMm: 215.9,
    sheetHeightMm: 279.4,
    labelsPerSheet: 80,
    columns: 4,
    rows: 20,
    labelWidthMm: 44.45,
    labelHeightMm: 12.7,
    marginTopMm: 12.7,
    marginLeftMm: 14.5,
    gapHorizontalMm: 3.05, // passo horizontal 47.5mm - largura 44.45 = 3.05mm
    gapVerticalMm: 0, // passo vertical 12.7mm = sem gap entre linhas
    isJewelryTag: false,
  },
  A4349: {
    id: 'A4349',
    label: 'A4 — Pimaco A4349 — 126 etiquetas por folha',
    description: '7 colunas × 18 linhas | 26,0 × 15,0 mm',
    sheetType: 'A4',
    // Folha A4 padrão: 210 x 297 mm
    sheetWidthMm: 210.0,
    sheetHeightMm: 297.0,
    labelsPerSheet: 126,
    columns: 7,
    rows: 18,
    labelWidthMm: 26.0,
    labelHeightMm: 15.0,
    marginTopMm: 13.0, // v0.0.241: geometria confirmada (sup 13 / inf 14 / esq 8 / dir 8)
    marginLeftMm: 8.0,
    gapHorizontalMm: 2.0, // passo horizontal 28.0mm - 26.0 = 2.0mm
    gapVerticalMm: 0, // passo vertical 15.0mm = sem gap
    isJewelryTag: false,
  },
  A4351: {
    id: 'A4351',
    label: 'A4 — Pimaco A4351 — 65 etiquetas por folha',
    description: '5 colunas × 13 linhas | 38,2 × 21,2 mm',
    sheetType: 'A4',
    // Folha A4 padrão: 210 x 297 mm
    sheetWidthMm: 210.0,
    sheetHeightMm: 297.0,
    labelsPerSheet: 65,
    columns: 5,
    rows: 13,
    labelWidthMm: 38.2,
    labelHeightMm: 21.2,
    marginTopMm: 10.7,
    marginLeftMm: 4.5,
    gapHorizontalMm: 2.5, // passo horizontal 40.7mm - 38.2 = 2.5mm
    gapVerticalMm: 0, // passo vertical 21.2mm = sem gap
    isJewelryTag: false,
  },
  EBF23: {
    id: 'EBF23',
    label: 'A4 — Singularis EBF23 — Etiqueta para anel — 40 etiquetas por folha',
    description:
      '2 colunas × 20 linhas | 82,0 × 10,0 mm (aba A 29mm + picote + aba B 28mm + rabicho 25mm sem arte)',
    sheetType: 'Carta',
    // v0.0.372: gabarito RE-MEDIDO pelo usuário na folha física (Carta
    // 215,9 × 279,4 mm). Grade 2 colunas × 20 linhas = 40 etiquetas de
    // 82 × 10 mm.
    // Vertical: margem superior 14mm; passo 12,684mm (etiqueta 10mm + vão
    // 2,684mm). Inícios das linhas: 14,00 / 26,68 / 39,37 / 52,05 / 64,74 /
    // 77,42 / 90,11 / 102,79 / 115,47 / 128,16 / 140,84 / 153,53 / 166,21 /
    // 178,89 / 191,58 / 204,26 / 216,95 / 229,63 / 242,32 / 255,00. A margem
    // inferior (~14,4mm) é CONSEQUÊNCIA, não parâmetro
    // (14 + 200 + 19×2,684 = 264,996 → sobra 14,404mm nos 279,4mm da Carta).
    // Horizontal (v0.0.372, validado na folha física): margem esquerda 25mm;
    // etiqueta de 82mm (lado A 29mm | picote | lado B 28mm | rabicho 25mm sem
    // arte); passo horizontal 84mm — coluna 1 vai de 25 a 107mm e a coluna 2
    // de 109 a 191mm; a margem direita resultante (~24,9mm) é CONSEQUÊNCIA
    // (25 + 82 + 2 + 82 = 191 → sobra 24,9mm nos 215,9mm da Carta).
    sheetWidthMm: 215.9,
    sheetHeightMm: 279.4,
    labelsPerSheet: 40,
    columns: 2,
    rows: 20,
    labelWidthMm: 82.0,
    labelHeightMm: 10.0,
    marginTopMm: 14.0,
    marginLeftMm: 25.0,
    gapHorizontalMm: 2.0, // passo horizontal 84mm — coluna 1: 25→107, coluna 2: 109→191
    gapVerticalMm: 2.684, // passo vertical 12,684mm (etiqueta 10mm + vão)
    isJewelryTag: true,
  },
}
