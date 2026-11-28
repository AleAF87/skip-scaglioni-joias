import { Volume2 } from 'lucide-react'

import { SCAN_AUDIO_MODES, ScanAudioMode } from '@/lib/scanAudioFeedback'

interface ScanAudioSelectorProps {
  value: ScanAudioMode
  onChange: (mode: ScanAudioMode) => void
}

/** Seletor de retorno sonoro da leitura (4 opções em botões segmentados). */
export function ScanAudioSelector({ value, onChange }: ScanAudioSelectorProps) {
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
    </div>
  )
}
