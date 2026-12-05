import { ProductFormValues } from './productFormModel'
import { ProductCategory, Brand } from '@/types'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { AlertCircle, Check, Plus, Tag } from 'lucide-react'

interface ProductFormIdentificacaoSectionProps {
  values: ProductFormValues
  setField: <K extends keyof ProductFormValues>(key: K, v: ProductFormValues[K]) => void
  categories: ProductCategory[]
  categoryError: string
  toggleCategory: (catId: string) => void
  brands: Brand[]
  knownSuppliers: string[]
  isCreatingBrand: boolean
  setIsCreatingBrand: (v: boolean) => void
  newBrandName: string
  setNewBrandName: (v: string) => void
  handleCreateBrandInline: () => void
  isAddingSupplier: boolean
  setIsAddingSupplier: (v: boolean) => void
  newSupplierName: string
  setNewSupplierName: (v: string) => void
  inputCls: string
}

/** SEÇÃO 1 do ProductForm: Identificação (Categorias Tipo+Metal, Nome, Marca,
 * Fornecedor c/ criação inline, Descrição). */
export function ProductFormIdentificacaoSection({
  values,
  setField,
  categories,
  categoryError,
  toggleCategory,
  brands,
  knownSuppliers,
  isCreatingBrand,
  setIsCreatingBrand,
  newBrandName,
  setNewBrandName,
  handleCreateBrandInline,
  isAddingSupplier,
  setIsAddingSupplier,
  newSupplierName,
  setNewSupplierName,
  inputCls,
}: ProductFormIdentificacaoSectionProps) {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 border-b border-[#E5DFD5] pb-2">
        <Tag className="h-4 w-4 text-[#7A5C2E]" />
        <h3 className="font-serif text-sm font-bold uppercase tracking-wider text-[#2D2A26]">
          1. Identificação
        </h3>
      </div>

      {/* Categorias (Multi-select agrupado com Tipo antes de Metal) */}
      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="text-xs font-semibold text-[#2D2A26]">Categorias (Tipo e Metal)</label>
          <span className="text-[11px] font-medium text-[#7A5C2E]">
            {values.categoriaIds.length} selecionada(s)
          </span>
        </div>
        <div className="p-3.5 rounded-xl border border-[#E5DFD5] bg-[#FDFBF7] space-y-3 max-h-52 overflow-y-auto">
          {/* Grupo Tipo */}
          <div>
            <div className="flex items-center gap-1.5 mb-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[#7A5C2E]" />
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#7A5C2E]">
                Tipo
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5 pl-3">
              {categories
                .filter((c) => c.group !== 'metal')
                .map((cat) => {
                  const isSelected = values.categoriaIds.includes(cat.id)
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => toggleCategory(cat.id)}
                      className={`text-xs px-2.5 py-1 rounded-lg border font-medium transition-all flex items-center gap-1.5 ${
                        isSelected
                          ? 'bg-[#7A5C2E] text-white border-[#7A5C2E] shadow-xs'
                          : 'bg-white text-[#6B655E] border-[#E5DFD5] hover:border-[#C6A664]'
                      }`}
                    >
                      {cat.name}
                      {isSelected && <Check className="h-3 w-3" />}
                    </button>
                  )
                })}
              {categories.filter((c) => c.group !== 'metal').length === 0 && (
                <span className="text-[11px] text-[#8C8275] italic">
                  Nenhum tipo cadastrado ainda.
                </span>
              )}
            </div>
          </div>

          {/* Grupo Metal */}
          <div className="pt-1.5 border-t border-[#E5DFD5]/70">
            <div className="flex items-center gap-1.5 mb-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[#C6A664]" />
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#7A5C2E]">
                Metal
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5 pl-3">
              {categories
                .filter((c) => c.group === 'metal')
                .map((cat) => {
                  const isSelected = values.categoriaIds.includes(cat.id)
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => toggleCategory(cat.id)}
                      className={`text-xs px-2.5 py-1 rounded-lg border font-medium transition-all flex items-center gap-1.5 ${
                        isSelected
                          ? 'bg-[#7A5C2E] text-white border-[#7A5C2E] shadow-xs'
                          : 'bg-white text-[#6B655E] border-[#E5DFD5] hover:border-[#C6A664]'
                      }`}
                    >
                      {cat.name}
                      {isSelected && <Check className="h-3 w-3" />}
                    </button>
                  )
                })}
              {categories.filter((c) => c.group === 'metal').length === 0 && (
                <span className="text-[11px] text-[#8C8275] italic">
                  Nenhum metal cadastrado ainda.
                </span>
              )}
            </div>
          </div>
        </div>
        <span className="text-[10px] text-[#8C8275]">
          Selecione as categorias de Tipo e Metal da joia.
        </span>
        {categoryError && (
          <span
            role="alert"
            className="flex items-center gap-1 text-[11px] text-red-600 font-medium mt-0.5"
          >
            <AlertCircle className="h-3 w-3" /> {categoryError}
          </span>
        )}
      </div>

      {/* Nome do produto (posicionado imediatamente após o grupo Metal) */}
      <div>
        <label className="text-xs font-semibold text-[#2D2A26] block mb-1">
          Nome do produto <span className="text-[#B3261E]">*</span>
        </label>
        <Input
          value={values.nomeProduto}
          onChange={(e) => setField('nomeProduto', e.target.value)}
          placeholder="Ex: Malha e Riviera com Ponto de Luz"
          className="h-11 text-sm font-medium"
          required
        />
      </div>

      {/* Marca e Fornecedor */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {/* Marca */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-xs font-semibold text-[#2D2A26]">Marca</label>
            <button
              type="button"
              onClick={() => setIsCreatingBrand(!isCreatingBrand)}
              className="text-[11px] text-[#7A5C2E] hover:underline font-semibold"
            >
              {isCreatingBrand ? 'Cancelar' : '+ Nova marca'}
            </button>
          </div>

          {isCreatingBrand ? (
            <div className="flex items-center gap-1.5">
              <Input
                value={newBrandName}
                onChange={(e) => setNewBrandName(e.target.value)}
                placeholder="Nome da nova marca..."
                className="h-9 text-xs"
              />
              <button
                type="button"
                onClick={handleCreateBrandInline}
                className="h-9 px-3 rounded-md bg-[#7A5C2E] text-white text-xs font-semibold"
              >
                Salvar
              </button>
            </div>
          ) : (
            <select
              value={values.marcaId}
              onChange={(e) => setField('marcaId', e.target.value)}
              className={inputCls}
            >
              <option value="">Selecione uma marca...</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Fornecedor */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-xs font-semibold text-[#2D2A26]">Fornecedor</label>
            <button
              type="button"
              onClick={() => setIsAddingSupplier(!isAddingSupplier)}
              className="text-[11px] text-[#7A5C2E] hover:underline font-semibold"
            >
              {isAddingSupplier ? 'Selecionar existente' : '+ Novo fornecedor'}
            </button>
          </div>

          {isAddingSupplier ? (
            <Input
              value={newSupplierName}
              onChange={(e) => {
                setNewSupplierName(e.target.value)
                setField('fornecedor', e.target.value)
              }}
              placeholder="Nome do novo fornecedor..."
              className="h-10 text-xs"
            />
          ) : (
            <select
              value={values.fornecedor}
              onChange={(e) => setField('fornecedor', e.target.value)}
              className={inputCls}
            >
              <option value="">Selecione ou digite...</option>
              {knownSuppliers.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Descrição */}
      <div>
        <label className="text-xs font-semibold text-[#2D2A26] block mb-1">
          Descrição do produto (texto longo com parágrafos)
        </label>
        <Textarea
          value={values.description}
          onChange={(e) => setField('description', e.target.value)}
          placeholder="Descreva detalhes, acabamento, banho, cuidados e características da joia..."
          rows={3}
          className="text-xs leading-relaxed"
        />
      </div>
    </div>
  )
}
