import React from 'react'
import { BarcodeSvg } from '@/components/BarcodeSvg'
import { formatCurrency } from '@/lib/formatters'

/**
 * Arte da etiqueta Singularis EBF23 (v0.0.373, célula de 82 mm) — LADOS
 * IGUAIS: este MESMO componente renderiza os dois lados (A 29mm e B 28mm,
 * mais o rabicho de 25mm que fica SEM arte, aplicados pelo pai), cada um
 * dentro de uma caixa com margem interna de 1,5 mm (aplicada pelo pai).
 *
 * Layout de cima para baixo:
 *  1. Nome (categorias + descrição)            — se showFullName
 *  2. Código de barras (sempre que houver código), mais baixinho
 *  3. Código numérico (NÃO o SKU) à esquerda   — se showCode
 *     Valor (preço de venda) à direita         — se showSellingPrice
 *
 * Cada elemento só aparece quando o usuário o marca na tela de impressão;
 * sem o elemento, o espaço simplesmente não existe na arte.
 */
interface Ebf23LabelArtProps {
  barcodeValue: string
  code: string
  fullName: string
  price?: number | string | null
  showCode: boolean
  showFullName: boolean
  showSellingPrice: boolean
}

export const Ebf23LabelArt: React.FC<Ebf23LabelArtProps> = ({
  barcodeValue,
  code,
  fullName,
  price,
  showCode,
  showFullName,
  showSellingPrice,
}) => {
  const hasBarcode = Boolean(barcodeValue)
  const nameText = (fullName || '').trim()
  const codeText = (code || '').trim()
  const priceNumber = Number(price)
  const hasPrice = Number.isFinite(priceNumber) && priceNumber > 0
  const showBottomLine = showCode && codeText !== ''

  return (
    <div className="w-full h-full flex flex-col justify-center overflow-hidden leading-none text-black">
      {/* 1. Nome (categorias + descrição) — em cima do código de barras */}
      {showFullName && nameText !== '' && (
        <div
          className="w-full overflow-hidden whitespace-nowrap text-black font-medium"
          style={{ fontSize: '1.6mm', lineHeight: 1.25 }}
        >
          {nameText}
        </div>
      )}

      {/* 2. Código de barras — mais baixinho (3.2mm) para caber com o nome acima */}
      {hasBarcode && (
        <div
          className="w-full"
          style={{ height: '3.2mm', marginTop: showFullName && nameText !== '' ? '0.4mm' : 0 }}
        >
          <BarcodeSvg value={barcodeValue} showText={false} height={28} />
        </div>
      )}

      {/* 3. Linha de baixo: código numérico à esquerda (fonte maior), valor à direita */}
      {showBottomLine && (
        <div
          className="w-full flex items-center justify-between overflow-hidden"
          style={{ fontSize: '1.6mm', lineHeight: 1.25, marginTop: '0.3mm' }}
        >
          <span className="font-mono font-bold whitespace-nowrap" style={{ fontSize: '2mm' }}>
            {codeText}
          </span>
          {showSellingPrice && hasPrice && (
            <span className="font-semibold whitespace-nowrap">{formatCurrency(priceNumber)}</span>
          )}
        </div>
      )}
    </div>
  )
}
