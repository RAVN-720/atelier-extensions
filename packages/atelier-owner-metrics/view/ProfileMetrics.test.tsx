// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import {cleanup,render,screen,within} from '@testing-library/react'
import {afterEach,expect,it} from 'vitest'
import {ProfileMetrics} from './ProfileMetrics'
import {ownerFixtures} from '@atelier-client/test-fixtures/owners'
afterEach(cleanup)
it('shows persona, loop and one chart per active metric with today and target', async () => {
  render(<ProfileMetrics metrics={ownerFixtures.profiles['shop-alerts'].metrics}/>)
  const metrics = screen.getByRole('list', { name: '指標' })
  const asks = within(metrics).getByRole('listitem', { name: '需要使用者回答的次數' })
  expect(within(asks).getByText(/^今日 /)).toBeVisible()
  expect(within(asks).getByText('目標 1')).toBeVisible()
  expect(asks.querySelector('svg polyline')).not.toBeNull()
})

it('shows an active probe with its script read-only beside its chart and no approval buttons', async () => {
  render(<ProfileMetrics metrics={ownerFixtures.profiles['clerk-eval'].metrics}/>)
  const metrics = await screen.findByRole('list', { name: '指標' })
  const probe = within(metrics).getByRole('listitem', { name: '等待測試環境的小時數' })
  expect(probe.querySelector('svg polyline')).not.toBeNull()
  expect(within(probe).getByText(/SELECT started_at, env_ready_at/).closest('pre')).not.toBeNull()
  expect(within(probe).queryByRole('textbox')).toBeNull()
  expect(screen.queryByRole('button', { name: '核准' })).toBeNull()
  expect(screen.queryByRole('button', { name: '不採用' })).toBeNull()
  expect(screen.queryByText('待核准探針')).toBeNull()
})

