import { useState } from 'react'
import { Volume2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { playScanSampleFeedback, SCAN_AUDIO_TOGGLES, ScanAudioFlags } from '@/lib/scanAudioFeedback'

interface ScanAudioSelectorProps {
  value: ScanAudioFlags
  onChange: (flags: ScanAudioFlags) => void
}

/**
 * Seletor de retorno sonoro da leitura: 4 switches COMBINÁVEIS, na ordem
 * Bipe → Código de barras → Categoria e nome → Valor (a fala segue a mesma
 * ordem). Todos desligados = silêncio total. Botão de teste de som toca a
 * amostra do que estiver ligado. Preferência por usuário no aparelho.
 */
export function ScanAudioSelector({ value, onChange }: ScanAudioSelectorProps) {
  const [isTesting, setIsTesting] = useState(false)

  const toggle = (key: keyof ScanAudioFlags) => {
    onChange({ ...value, [key]: !value[key] })
  }

  const anyEnabled = SCAN_AUDIO_TOGGLES.some((t) => value[t.key])

  const handleTestSound = async () => {
    setIsTesting(true)
    try {
      await playScanSampleFeedback(value)
    } finally {
      setIsTesting(false)
    }
  }

  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-2"
      role="group"
      aria-label="Retorno sonoro da leitura"
    >
      <span className="flex items-center gap-1.5 text-xs font-bold text-[#7A5C2E]">
        <Volume2 className="h-4 w-4" aria-hidden="true" />
        Áudio da leitura:
      </span>
      {SCAN_AUDIO_TOGGLES.map((opt) => (
        <label
          key={opt.key}
          className="flex items-center gap-1.5 text-xs text-[#7A5C2E] cursor-pointer select-none"
        >
          <Switch
            checked={value[opt.key]}
            onCheckedChange={() => toggle(opt.key)}
            aria-label={`Retorno sonoro: ${opt.label}`}
          />
          {opt.label}
        </label>
      ))}
      {anyEnabled && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isTesting}
          onClick={() => void handleTestSound()}
          aria-label="Testar som do retorno sonoro ligado"
          title="Tocar amostra do retorno sonoro"
          className="h-8 px-2.5 rounded-full border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8]"
        >
          <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      )}
    </div>
  )
}
