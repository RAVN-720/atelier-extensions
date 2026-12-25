import { createVoiceBridge } from './voice'
import type { RealtimeVoiceFeature, VoiceBridge } from '@atelier/extension-sdk'

export function activate(context: { features: { register(id: string, feature: RealtimeVoiceFeature): void }; onDispose(callback: () => void): void }) {
  const bridges = new Set<VoiceBridge>()
  context.features.register('realtime-voice', {
    voices: () => ['cove', 'arbor', 'breeze', 'ember', 'juniper', 'maple', 'sol', 'spruce', 'vale'],
    createBridge(host, emit) {
      const bridge = createVoiceBridge(host, emit)
      const dispose = bridge.dispose
      bridge.dispose = () => { bridges.delete(bridge); dispose() }
      bridges.add(bridge)
      return bridge
    }
  })
  context.onDispose(() => { for (const bridge of bridges) bridge.dispose(); bridges.clear() })
}
