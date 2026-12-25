// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { OwnerKpi, ownerTint } from './OwnerKpi'
import { OwnerAvatar } from './OwnerAuthor'
import { ownersTestClient } from '@atelier-client/test-fixtures/owners-client'
import { ownerFixtures } from '@atelier-client/test-fixtures/owners'
import type { OwnerScoreboard } from '@atelier-shared/contracts/atelier-owner'

afterEach(cleanup)

it.each([
  ['still being scored or failing', { pending: 2, waiting: 1, failed: 1 }, ['3 件完成的工作還在評點', '1 件完成的工作評點失敗']],
  ['all scored', { pending: 0, waiting: 0, failed: 0 }, []],
])("tells the user when the Atelier Owner's work is %s", async (_, counts, notes) => {
  const t = ownersTestClient(), owner = ownerFixtures.owners.find(o => o.kind === 'atelier')!
  const call = t.client.call
  t.client.call = (async (path: string, input?: unknown, ...rest: unknown[]) => {
    const value = await (call as (...args: unknown[]) => Promise<unknown>)(path, input, ...rest)
    if (path !== 'owner.scoreboard') return value
    const board = value as OwnerScoreboard
    return { ...board, kpi: { ...board.kpi!, coverage: { ...board.kpi!.coverage, ...counts } } }
  }) as typeof t.client.call
  render(<OwnerKpi client={t.client} owner={owner} variant="page" onClose={() => {}}/>)
  await screen.findByRole('list', { name: 'KPI' })
  expect(screen.queryAllByRole('status').map(note => note.textContent!.split('，')[0])).toEqual(notes)
})

it('shows the silhouette without a picture or when ready image bytes fail, and recovers for a new avatar', () => {
  const empty = render(<OwnerAvatar owner={{ avatar: null }}/>).container
  expect(empty.querySelector('span.owner-avatar > svg')).toBeInTheDocument()
  const owner = { handle: 'atelier', name: 'Atelier', avatar: { id: 'first', status: 'ready' as const, dataUrl: 'data:image/png;base64,first' } }
  const { container, rerender } = render(<OwnerAvatar owner={owner}/>)
  fireEvent.error(container.querySelector('img')!)
  expect(container.querySelector('span.owner-avatar > svg')).toBeInTheDocument()
  rerender(<OwnerAvatar owner={{ ...owner, avatar: { ...owner.avatar, id: 'second', dataUrl: 'data:image/png;base64,second' } }}/>)
  expect(container.querySelector('img')).toHaveAttribute('src', 'data:image/png;base64,second')
})

it('shows the latest value of every metric while opening independent charts in place', async () => {
  const t = ownersTestClient(), owner = ownerFixtures.owners.find(o => o.kind === 'atelier')!
  const { container } = render(<OwnerKpi client={t.client} owner={owner} variant="panel" onClose={() => {}}/>)
  await screen.findByRole('list', { name: 'KPI' })
  const summaries = screen.getAllByRole('button').filter(button => button.hasAttribute('aria-expanded'))
  expect(summaries).toHaveLength(4)
  expect(container.querySelectorAll('.owner-kpi-svg')).toHaveLength(1)
  fireEvent.click(summaries[1])
  expect(summaries[1]).toHaveAttribute('aria-expanded', 'true')
  expect(container.querySelectorAll('.owner-kpi-svg')).toHaveLength(2)
  fireEvent.click(summaries[0])
  expect(container.querySelectorAll('.owner-kpi-svg')).toHaveLength(1)
})

it('keeps reserved tints and legacy Unicode handle colours', () => {
  expect(['atelier', 'release', 'capacity', 'coach', 'dispatch', 'hr'].map(ownerTint))
    .toEqual(['sky', 'terracotta', 'sage', 'lilac', 'butter', 'sage'])
  for (const handle of ['__proto__', 'toString', 'constructor', '測試', '🌱空間', 'e\u0301', '']) {
    const hash = [...handle].reduce((n, char) => (n * 31 + char.codePointAt(0)!) >>> 0, 0)
    expect(ownerTint(handle)).toBe(['sky', 'terracotta', 'sage', 'lilac', 'butter', 'rose'][hash % 6])
  }
})
