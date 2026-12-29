import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import ReportPage from '../pages/ReportPage.jsx'

vi.hoisted(() => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://fake.supabase.co')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key')
})

const NOTICE = /its older photos now exist only there/
const PHOTOS = { before: [{ caption: 'Drain', purged: true }], progress: [], after: [{ path: 'c1/r1/after/new.jpg', caption: 'New' }] }

let report
let archived
let openedPdf

const json = body => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  report = { id: 'r1', report_date: '2026-10-01', data: { name: 'Roof A', findings: 'Old leak', photos: structuredClone(PHOTOS) } }
  openedPdf = vi.fn()
  vi.stubGlobal('open', openedPdf)
  vi.stubGlobal('fetch', async (input, init = {}) => {
    const url = String(input)
    if (url.includes('/api/generate-pdf')) return json({ url: 'https://files.test/r1.pdf', filename: 'r1.pdf', archived })
    if (init.method === 'PATCH') {
      Object.assign(report, JSON.parse(init.body))
      return new Response(null, { status: 204 })
    }
    return json(url.includes('/rest/v1/reports') ? report : { id: 1 })
  })
})

afterEach(() => vi.unstubAllGlobals())

async function openReport() {
  render(
    <MemoryRouter initialEntries={['/clients/c1/sites/s1/reports/r1']}>
      <Routes>
        <Route path="/clients/:clientId/sites/:siteId/reports/:reportId" element={<ReportPage />} />
      </Routes>
    </MemoryRouter>
  )
  await screen.findByText('PDF ready')
}

it('says that the photos exist only in the archived PDF, and still saves a mixed report whole', async () => {
  archived = true
  await openReport()
  expect(screen.getAllByText(NOTICE)).toHaveLength(2)

  fireEvent.change(screen.getByDisplayValue('Old leak'), { target: { value: 'New leak' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(report.data.findings).toBe('New leak'))
  expect(report.data.photos).toEqual(PHOTOS)

  await screen.findByText('PDF ready')
  fireEvent.click(screen.getByRole('button', { name: 'Share' }))
  expect(openedPdf).toHaveBeenCalledWith('https://files.test/r1.pdf', '_blank')
})

it('says nothing about an archive for other reports', async () => {
  archived = undefined
  await openReport()
  expect(screen.queryByText(NOTICE)).not.toBeInTheDocument()
})
