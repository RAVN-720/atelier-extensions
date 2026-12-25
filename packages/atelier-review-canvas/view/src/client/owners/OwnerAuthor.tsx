import viewCatalog from '../../../../messages.compiled.json'
import { compiledMessages, getLocale, useLocale as useUiLocale } from '../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable, Button } from '../../../../../../view-ui/Controls'
import { PageHeader } from '../../../../../../view-ui/Layout'
import { AgentWorking } from '../screens/AgentWorking'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { OwnerMention, OwnerSummary } from '../../shared/contracts/owners'
import type { WorkspaceAction, WorkspaceClient } from '../transport'
import { useOwnerMentions, useOwners, useResidentConversations } from './useOwners'

const BUST = 'M24.6 8.2c2.2-.9 4.6-.6 6.5.5 2.8.8 5.1 2.9 6.2 5.7.9 1.3 1.3 2.9 1.2 4.4.5 1.3.6 2.8.2 4.3l1.5 2.1-2 .3c-.2 1.5-.8 2.9-1.7 4.1l.3 2-2.1-.4c-1.1 1.4-2.4 2.5-3.9 3.3l.1 2.9c.1 1.2.8 2.1 1.9 2.6 1 .4 1.9.8 2.8 1.3A20.8 20.8 0 0 1 12.5 41.3c.9-.5 1.8-.9 2.8-1.3 1.1-.5 1.8-1.4 1.9-2.6l.1-2.9c-1.5-.8-2.8-1.9-3.9-3.3l-2.1.6.4-2.2c-.9-1.2-1.5-2.6-1.7-4.1l-2.1-.2 1.5-2.2c-.5-1.5-.4-3.1.1-4.6-.1-2.7 1-5.2 3-7 1-2.1 3-3.5 5.3-3.7 2.2-1.3 4.7-1.3 6.8.4z'

/** Round avatar; until the image is ready (or if it fails) a silhouette. */
export function OwnerAvatar({ owner, size = 24 }: { owner: Pick<OwnerSummary, 'avatar'>; size?: 16 | 20 | 24 | 32 | 40 | 48 | 80 }) {
  const [broken, setBroken] = useState<string | null>(null)
  const url = owner.avatar?.status === 'ready' ? owner.avatar.dataUrl : undefined
  if (url && broken !== url) return <img className="owner-avatar" data-size={size} src={url} alt="" onError={() => setBroken(url)}/>
  return <span className="owner-avatar" data-size={size} aria-hidden="true"><svg viewBox="0 0 48 48"><path d={BUST} fill="currentColor"/></svg></span>
}

const clock = (at: number) => new Date(at).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false })

/** Avatar, name and time above a message an owner wrote. */
export function OwnerAuthorHeader({ owner, createdAt, onOpenOwner }: { owner: OwnerSummary; createdAt: number; onOpenOwner?: (ownerId: string) => void }) {
  const who = <><OwnerAvatar owner={owner} size={24}/><strong>{owner.name}</strong></>
  return <PageHeader className="owner-author">
    {onOpenOwner
      ? <Pressable type="button" className="owner-author-who" aria-label={owner.name} onClick={() => onOpenOwner(owner.id)}>{who}</Pressable>
      : <span className="owner-author-who">{who}</span>}
    <time dateTime={new Date(createdAt).toISOString()}>{clock(createdAt)}</time>
  </PageHeader>
}

/** Under the user's message: who was asked and whether they are answering. Replied mentions show nothing; the reply is in the chat. */
export function MentionProgress({ mentions, owners, onRetry, disabled }: { mentions: OwnerMention[]; owners: OwnerSummary[]; onRetry: (mention: OwnerMention, requestId: string) => Promise<unknown>; disabled?: boolean }) {
  const shown = mentions.filter(m => m.status !== 'replied')
  if (!shown.length) return null
  return <div className="owner-mention-progress">
    {shown.map(mention => <MentionRow key={mention.id} mention={mention} owner={owners.find(o => o.id === mention.ownerId)} onRetry={onRetry} disabled={disabled}/>)}
  </div>
}

const RETRY_WAIT_MS = 10_000
function MentionRow({ mention, owner, onRetry, disabled }: { mention: OwnerMention; owner?: OwnerSummary; onRetry: (mention: OwnerMention, requestId: string) => Promise<unknown>; disabled?: boolean }) {
  useUiLocale()
  const [retrying, setRetrying] = useState(false), [error, setError] = useState('')
  // One request id per failed attempt: a lost or refused call is resent under the same id; an accepted one ends the attempt.
  const requestId = useRef<string | null>(null)
  const seen = useRef(mention)
  useEffect(() => {
    if (seen.current === mention) return
    seen.current = mention
    setRetrying(false)
  }, [mention])
  // An accepted retry that the next read does not reflect still gives the button back.
  useEffect(() => {
    if (!retrying) return
    const timer = setTimeout(() => setRetrying(false), RETRY_WAIT_MS)
    return () => clearTimeout(timer)
  }, [retrying])
  const name = owner?.name ?? mention.ownerId
  const avatar = owner ? <OwnerAvatar owner={owner} size={16}/> : null
  if (mention.status === 'failed') return <p className="owner-mention-state" data-state="failed">
    {avatar}<span><strong>{name}</strong> {uiText("沒有回覆：")}{error || mention.error || uiText('原因不明')}</span>
    <Button type="button" disabled={disabled || retrying} onClick={() => {
      if (retrying) return
      requestId.current ??= newRequestId()
      setRetrying(true); setError('')
      void onRetry(mention, requestId.current).then(() => { requestId.current = null }, e => { setRetrying(false); setError(e instanceof Error ? e.message : String(e)) })
    }}>{retrying ? uiText('重試中') : uiText('重試')}</Button>
  </p>
  const thinking = mention.status === 'thinking'
  const status = thinking ? uiText('回覆中') : msg`等待回覆${mention.error ? `：${mention.error}` : ''}`
  const label = `${name} ${status}`
  return <p className="owner-mention-state" data-state={mention.status}>
    {avatar}<strong>{name}</strong>
    <AgentWorking label={status} statusLabel={label} since={mention.createdAt} tone="quiet"/>
  </p>
}

const newRequestId = () => globalThis.crypto?.randomUUID?.() ?? `retry-${Date.now()}-${Math.random().toString(36).slice(2)}`

/** Owners for one chat or work session: who wrote what, which @mentions are pending, and pills. */
export interface OwnerPeople {
  active: OwnerSummary[]; all: OwnerSummary[]; byId: Map<string, OwnerSummary>; handles: string[]
  mentionsFor: (messageId: string) => OwnerMention[]
  /** An owner's current or past resident conversation, archived owners included. */
  isResidentConversation: (conversationId: string) => boolean
  /** The resident-conversation read has answered; before that only listed owners' chats are known. */
  residentKnown: boolean
  retry: (mention: OwnerMention, requestId: string) => Promise<unknown>
  onOpenOwner?: (ownerId: string) => void
}
export function useOwnerPeople(client: WorkspaceClient, source: { kind: 'chat' | 'work_session'; id: string } | null, action: WorkspaceAction, onOpenOwner?: (ownerId: string) => void): OwnerPeople {
  const { owners } = useOwners(client)
  const residents = useResidentConversations(client)
  const { mentions, reload } = useOwnerMentions(client, source)
  const lists = useMemo(() => {
    const all = Array.isArray(owners) ? owners : []
    const resident = new Set([...residents.ids, ...all.flatMap(o => [o.conversationId, ...o.pastConversationIds ?? []])])
    return { active: all.filter(o => o.status === 'active'), all, byId: new Map(all.map(o => [o.id, o])), handles: all.map(o => o.handle), isResidentConversation: (id: string) => resident.has(id), residentKnown: residents.known }
  }, [owners, residents.ids, residents.known])
  const bySource = useMemo(() => {
    const map = new Map<string, OwnerMention[]>()
    for (const m of Array.isArray(mentions) ? mentions : []) map.set(m.sourceMessageId, [...map.get(m.sourceMessageId) ?? [], m])
    return map
  }, [mentions])
  return {
    ...lists,
    mentionsFor: messageId => bySource.get(messageId) ?? [],
    retry: async (mention, requestId) => { await action('owners.retryMention', { requestId, mentionId: mention.id }, requestId); reload() },
    onOpenOwner
  }
}

/** A chat row: an owner's message gets the owner's header; the user's message lists the owners still answering it. */
export function OwnerArticle({ people, message, disabled, children }: { people: OwnerPeople; message: { id: string; role: string; createdAt: number; authorOwnerId?: string | null }; disabled: boolean; children: ReactNode }) {
  const author = message.authorOwnerId ? people.byId.get(message.authorOwnerId) : undefined
  if (author) return <article className="mobile-message owner-authored" data-role="assistant">
    <OwnerAuthorHeader owner={author} createdAt={message.createdAt} onOpenOwner={people.onOpenOwner}/>
    {children}
  </article>
  return <article className="mobile-message" data-role={message.role}>
    {children}
    {message.role === 'user' && <MentionProgress mentions={people.mentionsFor(message.id)} owners={people.all} onRetry={people.retry} disabled={disabled}/>}
  </article>
}
