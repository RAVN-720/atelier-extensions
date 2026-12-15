import { Button } from '../../../../../../view-ui/Controls'
import { Mic, Square } from 'lucide-react'

/** Which transcriber an explicit recording uses; a retry keeps its recording's own provider. */
export type DictationProvider = 'subscription' | 'hex'
export type VoicePhase = 'idle' | 'starting' | 'recording' | 'transcribing'

export const voiceProviderLabel = (provider: DictationProvider) => provider === 'hex' ? 'Hex' : 'GPT 訂閱'

const action: Record<VoicePhase, string> = { idle: '開始錄音', starting: '正在開啟麥克風', recording: '結束錄音', transcribing: '正在轉錄' }

/** New recordings always use Hex; retries keep the saved recording's provider. */
export function VoiceProviderButtons({ phase, disabled, onPress }: {
  phase: VoicePhase
  disabled: boolean
  onPress: (provider: DictationProvider) => void
}) {
  return <div className="voice-provider-buttons" role="group" aria-label="錄音">
    <Button variant="icon" type="button" className="voice-provider-button"
      aria-label={action[phase]} title={action[phase]} aria-pressed={phase === 'recording'}
      disabled={disabled || phase === 'starting' || phase === 'transcribing'}
      onClick={() => onPress('hex')} onContextMenu={e => e.preventDefault()}
      onKeyDown={e => { if (e.repeat && [' ', 'Enter'].includes(e.key)) e.preventDefault() }}>
      {phase === 'recording' ? <Square size={18} aria-hidden="true"/> : <Mic size={18} aria-hidden="true"/>}
    </Button>
  </div>
}

/** One status line for every entrypoint, naming where the words are produced. */
export function voiceStatus(phase: VoicePhase, provider: DictationProvider | null) {
  // A retry runs on its recording's saved provider, which the view may not know.
  const name = provider ? `${voiceProviderLabel(provider)} · ` : ''
  if (phase === 'starting') return `${name}正在開啟麥克風…`
  if (phase === 'recording') return `${name}正在聆聽 · 再點一下停止 · 最長 60 秒`
  if (phase === 'transcribing') return provider === 'hex' ? 'Hex · 正在主機上轉成文字…' : `${name}正在轉成文字…`
  return ''
}
