export interface OwnerAvatar {
  id: string
  status: 'generating' | 'ready' | 'failed'
  dataUrl?: string
  error?: string
}

export interface PreparedOwnerAvatar {
  ownerId: string
  handle: string
  expectedAvatarId: string | null
  pngBase64: string
}

export interface AvatarOwner {
  id: string
  handle: string
  status: string
  avatarId: string | null
  persona: string
  name: string
  loop: string
  projectId: string | null
}

export interface OwnedProject {
  name: string
  emblem: { bytes: Buffer; extension: string } | null
}

export interface AvatarColor { name: string; style: string }

export interface AvatarRunOptions {
  images: string[]
  usage: { purpose: 'owner-avatar'; sourceId: string }
  cwd: string
  includeMcp: false
  timeoutMs: number
  systemPrompt: string
  prompt: string
}

export interface OwnerAvatarHost {
  dataPath(): string
  owner(id: string): AvatarOwner | null
  ownedProject(id: string, projectId: string | null): OwnedProject | null
  setGeneratingAvatar(id: string, avatarId: string): void
  installPreparedPointer(input: Omit<PreparedOwnerAvatar, 'pngBase64'>, avatarId: string, now: number): boolean
  replaceActivePointer(id: string, avatarId: string, now: number): boolean
  decodeImage(bytes: Buffer, options: { extension: '.png' }): Promise<string | null>
  runCodex(options: AvatarRunOptions): Promise<unknown>
  notify(id: string): void
  emblemStyle: {
    color(handle: string): AvatarColor
    hasReservedEmblem(handle: string): boolean
    disc(colorName: string): string
    language: string
    fillSquare: string
  }
}
