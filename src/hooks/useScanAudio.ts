import { useCallback, useRef, useState } from 'react'

import { getScanAudioMode, saveScanAudioMode, ScanAudioMode } from '@/lib/scanAudioFeedback'

/**
 * Controle do retorno sonoro da leitura na montagem da maleta.
 * - Escolha por usuário, salva no localStorage (`maleta-scan-audio:<userId>`).
 * - `audioModeRef` dá o modo atual para callbacks/ref (o processScan lê dele
 *   sem recriar closures a cada troca de opção).
 * - `changeAudioMode` persiste e devolve a nova escolha.
 */
export function useScanAudio(userId: string | null | undefined) {
  const [audioMode, setAudioMode] = useState<ScanAudioMode>(() => getScanAudioMode(userId))
  const audioModeRef = useRef<ScanAudioMode>(audioMode)

  const changeAudioMode = useCallback(
    (mode: ScanAudioMode): ScanAudioMode => {
      audioModeRef.current = mode
      setAudioMode(mode)
      saveScanAudioMode(userId, mode)
      return mode
    },
    [userId],
  )

  return { audioMode, audioModeRef, changeAudioMode }
}
