import { vi } from 'vitest'
vi.mock('@atelier-main/quota-policy-feature', async () => { const { quotaPolicy } = await import('../rust/host.mjs'); return { quotaPolicyFeature: () => quotaPolicy } })
// jsdom has no CSS.escape; react-aria uses it to scroll an open Select to its selected option.
if (typeof window !== 'undefined' && typeof globalThis.CSS?.escape !== 'function') {
  globalThis.CSS = { ...globalThis.CSS, escape: (value: string) => String(value).replace(/[^a-zA-Z0-9_-]/g, char => `\\${char}`) } as typeof CSS
}
