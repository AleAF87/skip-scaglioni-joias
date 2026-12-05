import { ProductFormValues } from './productFormModel'
import { Input } from '@/components/ui/input'
import { DollarSign, Lock } from 'lucide-react'
import { formatCurrency } from '@/lib/formatters'

interface ProductFormValoresSectionProps {
  values: ProductFormValues
  setField: <K extends keyof ProductFormValues>(key: K, v: ProductFormValues[K]) => void
  handleNumericInput: (
    raw: string,
    key: keyof ProductFormValues,
    opts?: { integer?: boolean },
  ) => void
  validatePrices: () => boolean
  priceError: string
  sellNum: number
  costNum: number
  calculatedProfit: number
  calculatedMarginPercent: number | null
}

/** SEÇÃO 2 do ProductForm: Valores (Custo, Preço de venda, Preço promocional,
 * Lucro e % de ganho calculados ao vivo — não editáveis). */
export function ProductFormValoresSection({
  values,
  setField,
  handleNumericInput,
  validatePrices,
  priceError,
  sellNum,
  costNum,
  calculatedProfit,
  calculatedMarginPercent,
}: ProductFormValoresSectionProps) {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 border-b border-[#E5DFD5] pb-2">
        <DollarSign className="h-4 w-4 text-[#7A5C2E]" />
        <h3 className="font-serif text-sm font-bold uppercase tracking-wider text-[#2D2A26]">
          2. Valores
        </h3>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {/* Custo unitário */}
        <div>
          <label className="text-xs font-semibold text-[#2D2A26] block mb-1">
            Custo unitário (R$, opcional)
          </label>
          <Input
            type="number"
            step="0.01"
            min="0"
            value={values.custoUnitario}
            onChange={(e) => handleNumericInput(e.target.value, 'custoUnitario')}
            placeholder="0,00"
            className="h-10 text-xs font-mono font-semibold"
          />
        </div>

        {/* Preço de venda */}
        <div>
          <label className="text-xs font-semibold text-[#2D2A26] block mb-1">
            Preço de venda (R$) <span className="text-[#B3261E]">*</span>
          </label>
          <Input
            type="number"
            step="0.01"
            min="0.01"
            value={values.precoVenda}
            onChange={(e) => handleNumericInput(e.target.value, 'precoVenda')}
            onBlur={validatePrices}
            placeholder="0,00"
            className="h-10 text-xs font-mono font-bold text-[#2E7D4F]"
            required
          />
        </div>

        {/* Preço promocional */}
        <div>
          <label className="text-xs font-semibold text-[#2D2A26] block mb-1">
            Preço promocional (R$, opcional)
          </label>
          <Input
            type="number"
            step="0.01"
            min="0"
            value={values.precoPromocional}
            onChange={(e) => handleNumericInput(e.target.value, 'precoPromocional')}
            onBlur={validatePrices}
            placeholder="0,00"
            className={`h-10 text-xs font-mono font-semibold ${priceError ? 'border-red-500' : ''}`}
          />
          {priceError ? (
            <span className="text-[11px] text-red-600 font-medium block mt-0.5">{priceError}</span>
          ) : (
            <span className="text-[10px] text-[#8C8275]">Deve ser menor que o preço de venda</span>
          )}
        </div>
      </div>

      {/* Campos calculados ao vivo: Lucro e Percentual de ganho (não editáveis) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-3.5 rounded-xl bg-[#FDFBF7] border border-[#E5DFD5]">
        {/* Lucro */}
        <div>
          <label className="text-xs font-semibold text-[#2D2A26] flex items-center gap-1 mb-1">
            <Lock className="h-3 w-3 text-[#8C8275]" /> Lucro (venda − custo)
          </label>
          <Input
            value={sellNum > 0 ? formatCurrency(calculatedProfit) : 'R$ 0,00'}
            readOnly
            disabled
            className={`h-10 text-xs font-mono font-bold bg-white ${
              calculatedProfit >= 0 ? 'text-[#2E7D4F]' : 'text-[#B3261E]'
            }`}
          />
          <span className="text-[10px] text-[#8C8275]">
            {costNum > 0
              ? 'Calculado automaticamente: preço de venda menos o custo unitário'
              : 'Sem custo informado: lucro equivale ao preço de venda'}
          </span>
        </div>

        {/* Percentual de ganho */}
        <div>
          <label className="text-xs font-semibold text-[#2D2A26] flex items-center gap-1 mb-1">
            <Lock className="h-3 w-3 text-[#8C8275]" /> Percentual de ganho
          </label>
          <Input
            value={
              calculatedMarginPercent !== null
                ? `${calculatedMarginPercent.toLocaleString('pt-BR', {
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1,
                  })}%`
                : '—'
            }
            readOnly
            disabled
            className="h-10 text-xs font-mono font-bold bg-white text-[#7A5C2E]"
          />
          <span className="text-[10px] text-[#8C8275]">
            {costNum > 0
              ? 'Margem sobre o custo (lucro / custo × 100)'
              : 'Exibido como "—" quando custo estiver vazio ou zero'}
          </span>
        </div>
      </div>
      <p className="text-[11px] text-[#8C8275] italic">
        * Qualquer alteração futura de valores criará automaticamente um registro no histórico de
        preços.
      </p>
    </div>
  )
}
