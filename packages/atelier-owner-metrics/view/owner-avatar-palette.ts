/** Avatars follow the shared emblem language (src/shared/emblem-language.ts, 2026-11-24):
 * each owner's identity colour becomes its disc, its emblem a luminous symbol. */
export const OWNER_AVATAR_PALETTE = [
  { name: 'cobalt blue', hex: '#2864DC', tint: 'sky', style: 'a luminous symbol chosen to fit the owner work loop' },
  { name: 'coral orange', hex: '#E76B3D', tint: 'terracotta', style: 'a luminous symbol chosen to fit the owner work loop' },
  { name: 'emerald green', hex: '#16845B', tint: 'sage', style: 'a luminous symbol chosen to fit the owner work loop' },
  { name: 'violet purple', hex: '#8652C7', tint: 'lilac', style: 'a luminous symbol chosen to fit the owner work loop' },
  { name: 'gold yellow', hex: '#E5B72F', tint: 'butter', style: 'a luminous symbol chosen to fit the owner work loop' },
  { name: 'raspberry pink', hex: '#CF427B', tint: 'rose', style: 'a luminous symbol chosen to fit the owner work loop' }
] as const

export type OwnerAvatarColor = Omit<(typeof OWNER_AVATAR_PALETTE)[number], 'style'> & { style: string }

// Handles are immutable. Preserve existing identity colors; HR keeps its prior hashed color.
// New identities use the same deterministic fallback on every device.
const RESERVED_COLORS: Readonly<Record<string, number>> = Object.freeze({ atelier: 0, release: 1, capacity: 2, coach: 3, dispatch: 4, hr: 2 })
const EMBLEMS: Readonly<Record<string, string>> = Object.freeze({
  atelier: 'a luminous symbol of a small flag on a mountain peak',
  release: 'a luminous rocket symbol rising on a short trail',
  dispatch: 'a luminous symbol of a coin beside three rising bars',
  capacity: 'a luminous symbol of three stacked cubes',
  coach: 'a luminous fox-head silhouette',
  hr: 'a luminous symbol of three small rounded figures side by side'
})

/** True when the handle has a reserved symbol of its own, which wins over a project's emblem. */
export function ownerHasReservedEmblem(handle: string): boolean {
  return Object.prototype.hasOwnProperty.call(EMBLEMS, handle)
}

export function ownerAvatarColor(handle: string): OwnerAvatarColor {
  if (Object.prototype.hasOwnProperty.call(RESERVED_COLORS, handle)) return { ...OWNER_AVATAR_PALETTE[RESERVED_COLORS[handle]], style: EMBLEMS[handle] }
  let hash = 0
  for (const char of handle) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return OWNER_AVATAR_PALETTE[hash % OWNER_AVATAR_PALETTE.length]
}
