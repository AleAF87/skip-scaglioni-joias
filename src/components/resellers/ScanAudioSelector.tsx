import { Volume2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  SCAN_AUDIO_MODES,
  ScanAudioMode,
  playScanFeedback,
  speakText,
} from '@/lib/scanAudioFeedback'

interface ScanAudioSelectorProps {
  value: ScanAudioMode
  onChange: (mode: ScanAudioMode) => void
}

const SAMPLE_CODE = '584975'
const SAMPLE_SPEECH = 'Anel, Solitário Ouro 18k'

/**
 * Seletor de retorno sonoro da leitura (4 opções em botões segmentados) com
 * botão de teste de som (ícone de alto-falante): toca a amostra na opção
 * atual — bipe primeiro e, depois (após a duração do bipe + 80ms), a voz.
 * Visível somente quando a opção não é "Mudo".
 */
export function ScanAudioSelector({ value, onChange }: ScanAudioSelectorProps) {
  const handleTestSound = async () => {
    // Mesma sequência do retorno real: bipe primeiro, voz depois.
    try {
      await playScanFeedback(value, 'ok', SAMPLE_CODE, {
        nome_produto: 'Solitário Ouro 18k',
        description: 'Solitário Ouro 18k',
      } as never)
    } finally {
      // "Voz: categoria e nome" fala a amostra com o nome fictício do produto;
      // "Voz: código de barras" já falou o código dentro de playScanFeedback.
      if (value === 'voice-name') {
        await speakText(SAMPLE_SPEECH)
      }
    }
  }

  return (
    <div
      className="flex flex-wrap items-center gap-2"
      role="group"
      aria-label="Retorno sonoro da leitura"
    >
      <span className="flex items-center gap-1.5 text-xs font-bold text-[#7A5C2E]">
        <Volume2 className="h-4 w-4" aria-hidden="true" />
        Áudio da leitura:
      </span>
      <div className="flex flex-wrap gap-1.5">
        {SCAN_AUDIO_MODES.map((opt) => {
          const active = opt.value === value
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(opt.value)}
              className={`text-xs h-8 px-3 rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A5C2E] ${
                active
                  ? 'bg-[#7A5C2E] border-[#7A5C2E] text-white font-semibold'
                  : 'bg-white border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8]'
              }`}
            >
              {opt.label}
            </button>
          )
        })}
      </div>
      {value !== 'mute' && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void handleTestSound()}
          aria-label={`Testar som da opção ${SCAN_AUDIO_MODES.find((m) => m.value === value)?.label}`}
          title="Tocar amostra do retorno sonoro"
          className="h-8 px-2.5 rounded-full border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8]"
        >
          <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      )}
    </div>
  )
}
