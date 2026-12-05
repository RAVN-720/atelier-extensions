export const OWNER_HANDLE = /^[a-z0-9-]{2,24}$/

export function isValidOwnerHandle(handle: string): boolean {
  return OWNER_HANDLE.test(handle)
}

const MENTION = /(^|[\s(（，,。:：])@([A-Za-z0-9-]{2,24})(?![A-Za-z0-9-])/g
/** A fresh global copy of the mention pattern: group 1 is the lead, group 2 the handle. */
export const ownerMentionPattern = () => new RegExp(MENTION.source, 'g')

function withoutCode(text: string): string {
  return text.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ')
}

/** Handles after `@` at a word start; lower-cased, de-duplicated, in order. Ignores code spans/blocks and emails. */
export function parseOwnerMentions(text: string): string[] {
  const found: string[] = []
  for (const match of withoutCode(text).matchAll(MENTION)) {
    const handle = match[2].toLowerCase()
    if (isValidOwnerHandle(handle) && !found.includes(handle)) found.push(handle)
  }
  return found
}

/** True when the text is only mentions and whitespace. */
export function isMentionOnly(text: string): boolean {
  if (!parseOwnerMentions(text).length) return false
  return text.replace(MENTION, (_all, lead: string) => lead).trim() === ''
}

/** Suggest a handle from a display name (ascii lower, spaces to '-', strip others; fallback 'owner'). */
export function suggestOwnerHandle(name: string): string {
  const handle = name.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 24).replace(/-$/, '')
  return isValidOwnerHandle(handle) ? handle : 'owner'
}
