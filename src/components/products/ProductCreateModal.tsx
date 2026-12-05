import React from 'react'
import { Product } from '@/types'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { PackagePlus, X } from 'lucide-react'
import { ProductForm, ProductFormHandle } from './ProductForm'

interface ProductCreateModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess: (newProduct: Product) => void
}

/**
 * Modal de criação de produto (/produtos). Desde a unificação, apenas o
 * casco visual do modal (cabeçalho, rodapé, cancelar) — TODO o formulário
 * (7 seções) vive no ProductForm compartilhado, usado também pela edição.
 */
export function ProductCreateModal({ open, onOpenChange, onSuccess }: ProductCreateModalProps) {
  const formHandleRef = React.useRef<ProductFormHandle>(null)
  const [isSaving, setIsSaving] = React.useState(false)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-4xl max-h-[92vh] overflow-y-auto bg-white p-0 gap-0 border-[#E5DFD5]"
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => {
          // Esc cancela o cadastro explicitamente (comportamento igual ao botão X / Cancelar)
          e.preventDefault()
          if (!isSaving) onOpenChange(false)
        }}
      >
        {/* Botão X no topo direito para cancelar o cadastro (clique fora NÃO fecha) */}
        <button
          type="button"
          onClick={() => !isSaving && onOpenChange(false)}
          disabled={isSaving}
          aria-label="Cancelar cadastro do produto"
          title="Cancelar cadastro (Esc)"
          className="absolute right-3 top-3 z-20 h-9 w-9 rounded-full flex items-center justify-center text-[#6B655E] hover:text-[#2D2A26] hover:bg-[#F3EAD8] focus-visible:ring-2 focus-visible:ring-[#C6A664] focus-visible:outline-none transition-colors disabled:opacity-50"
        >
          <X className="h-5 w-5" />
        </button>
        <DialogHeader className="p-6 border-b border-[#E5DFD5] bg-gradient-to-r from-white via-[#FDFBF7] to-white sticky top-0 z-10 pr-14">
          <div className="flex items-center gap-3">
            <span className="p-2.5 rounded-xl bg-gradient-to-tr from-[#7A5C2E]/20 via-[#C6A664]/30 to-[#E8D5A3]/40 text-[#7A5C2E] shadow-xs">
              <PackagePlus className="h-6 w-6" />
            </span>
            <div>
              <DialogTitle className="font-serif text-xl sm:text-2xl font-bold text-[#2D2A26]">
                Adicionar novo produto
              </DialogTitle>
              <DialogDescription className="text-xs text-[#6B655E]">
                Scaglioni Joias • Cadastro completo com códigos automáticos, precificação e estoque
                inicial
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <ProductForm
          ref={formHandleRef}
          mode="create"
          onSaved={(created) => {
            onSuccess(created)
            onOpenChange(false)
          }}
          onCancel={() => onOpenChange(false)}
          onSavingChange={setIsSaving}
        />

        {/* Rodapé com os botões (fora do <form>, aciona via ref) */}
        <div className="p-6 border-t border-[#E5DFD5] bg-[#FDFBF7] sticky bottom-0 z-10 flex-col sm:flex-row gap-2 sm:gap-3 flex justify-end">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            disabled={isSaving}
            className="h-11 px-6 font-medium rounded-md border border-[#E5DFD5] text-[#2D2A26] hover:bg-[#F3EAD8] transition-colors disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => formHandleRef.current?.submit()}
            disabled={isSaving}
            className="h-11 px-6 font-bold shadow-md rounded-md text-white bg-gradient-to-r from-[#7A5C2E] via-[#A88742] to-[#7A5C2E] hover:from-[#634924] hover:to-[#634924] transition-colors disabled:opacity-50"
          >
            {isSaving
              ? 'Salvando e registrando estoque...'
              : 'Salvar produto e registrar estoque inicial'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
