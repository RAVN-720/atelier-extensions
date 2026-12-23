import React from "react"
import { expect, it, vi } from 'vitest'
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '../../../view-ui/test-setup'

it('keeps a month or resumes the calendar through the shared listboxes', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  document.body.innerHTML = '<div id="root"></div>'
  const emit = vi.fn()
  const subscribers = new Set<Function>()
  vi.stubGlobal('atelierView', { emit, onState: (receive: Function) => {
    subscribers.add(receive)
    receive({ params: { appearanceMonth: '10', appearancePinned: '10' } })
    return () => subscribers.delete(receive)
  } })
  const user = userEvent.setup()
  await import('../view/index')
  const bar = await screen.findByRole('group', { name: '每月外觀' })
  const month = await screen.findByRole('button', { name: /選擇月份/ })
  expect(month.textContent).toContain('11 月 · 墨林')
  expect(bar.querySelectorAll('button.prop-seg .prop-disc')).toHaveLength(2)
  expect(screen.getByRole('heading', { level: 2, name: '外觀更新' })).toBeTruthy()
  expect(screen.getByRole('img', { name: /目前樣式/ })).toBeTruthy()
  const trigger = screen.getByRole('button', { name: /外觀更新/ })
  await user.click(trigger)
  expect(screen.getByRole('option', { name: '保留目前外觀' }).getAttribute('aria-selected')).toBe('true')
  await user.keyboard('{Escape}')
  expect(emit).not.toHaveBeenCalled()
  await user.click(trigger)
  await user.click(screen.getByRole('option', { name: '每月自動更換' }))
  expect(emit).toHaveBeenCalledWith('selectAppearance', null)
  await user.click(screen.getByRole('button', { name: /選擇月份/ }))
  expect(screen.getAllByRole('option')).toHaveLength(12)
  await user.keyboard('{Home}{Enter}')
  expect(emit).toHaveBeenLastCalledWith('selectAppearance', 0)
  await act(async () => {
    subscribers.forEach(receive => receive({ locale: 'en', params: { appearanceMonth: '10', appearancePinned: '10' } }))
  })
  expect(await screen.findByRole('group', { name: 'Monthly themes' })).toBe(bar)
  expect(month.textContent).toContain('November · Ink forest')
  expect(emit).toHaveBeenCalledTimes(2)
  // The globals stay: the page is still mounted and may render once more, and no other test shares this file's window.
})
