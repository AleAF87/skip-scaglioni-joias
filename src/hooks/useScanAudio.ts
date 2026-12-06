import { useCallback, useEffect, useRef, useState } from 'react'

import {
  getScanAudioFlags,
  initScanAudioVoices,
  saveScanAudioFlags,
  ScanAudioFlags,
} from '@/lib/scanAudioFeedback'

/**
 * Controle do retorno sonoro da leitura na montagem da maleta.
 * - 4 switches combináveis (bipe, código, categoria/nome, valor), por usuário,
 *   salvos no localStorage (`maleta-scan-audio-flags:<userId>`), com migração
 *   automática da preferência antiga do modo único.
 * - `audioFlagsRef` dá o estado atual para callbacks/ref (o processScan lê dele
 *   sem recriar closures a cada troca de opção).
 * - Aquece a lista de vozes na montagem (voz feminina pt-BR já na 1ª leitura).
 */
export function useScanAudio(userId: string | null | undefined) {
  const [audioFlags, setAudioFlags] = useState<ScanAudioFlags>(() => getScanAudioFlags(userId))
  const audioFlagsRef = useRef<ScanAudioFlags>(audioFlags)

  const changeAudioFlags = useCallback(
    (flags: ScanAudioFlags): ScanAudioFlags => {
      audioFlagsRef.current = flags
      setAudioFlags(flags)
      saveScanAudioFlags(userId, flags)
      return flags
    },
    [userId],
  )

  // Aquecimento das vozes desde a montagem (evita a voz masculina padrão na
  // primeira leitura da sessão).
  useEffect(() => {
    initScanAudioVoices()
  }, [])

  return { audioFlags, audioFlagsRef, changeAudioFlags }
}
