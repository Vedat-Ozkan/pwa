import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import ReportPage from '../pages/ReportPage.jsx'
import SitePage from '../pages/SitePage.jsx'
import ClientPage from '../pages/ClientPage.jsx'

const { rows, requests, database } = vi.hoisted(() => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://fake.supabase.co')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key')
  return { rows: {}, requests: [], database: { failWrites: false } }
})

const PHOTO = 'c1/r1/before/photo.jpg'

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

async function fakeFetch(input, init = {}) {
  const url = String(input)
  const method = init.method ?? 'GET'
  requests.push({ method, url, body: init.body })
  if (!url.includes('/rest/v1/')) return json({})
  const table = new URL(url).pathname.split('/').pop()
  if (method !== 'GET') {
    if (database.failWrites) return json({ message: 'offline' }, 500)
    if (method === 'PATCH') Object.assign(rows[table][0], JSON.parse(init.body))
    if (method === 'DELETE') rows[table] = []
    return new Response(null, { status: 204 })
  }
  const single = new Headers(init.headers).get('Accept')?.includes('vnd.pgrst.object')
  return json(single ? rows[table][0] : rows[table])
}

beforeEach(() => {
  requests.length = 0
  database.failWrites = false
  Object.assign(rows, {
    clients: [{ id: 'c1', client_name: 'Acme' }],
    job_sites: [{ id: 's1', client_id: 'c1', job_address: '1 Main St' }],
    company_settings: [{ id: 1, company_name: 'HSX' }],
    reports: [{
      id: 'r1', job_site_id: 's1', report_date: '2026-12-01', updated_at: '2026-12-01T10:00:00Z',
      data: { name: 'Roof A', photos: { before: [{ path: PHOTO, caption: '' }], progress: [], after: [] } },
      pdf_path: 'r1.pdf', pdf_storage: 'supabase',
    }],
  })
  vi.stubGlobal('fetch', fakeFetch)
  vi.stubGlobal('confirm', () => true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function open(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<div>Home</div>} />
        <Route path="/clients/:clientId" element={<ClientPage />} />
        <Route path="/clients/:clientId/sites/:siteId" element={<SitePage />} />
        <Route path="/clients/:clientId/sites/:siteId/reports/:reportId" element={<ReportPage />} />
      </Routes>
    </MemoryRouter>
  )
}

const REPORT_URL = '/clients/c1/sites/s1/reports/r1'
const fileDeletions = () => requests.filter(({ method, url, body }) =>
  (url.includes('/api/photos') && String(body).includes('"delete"')) ||
  (url.includes('/storage/v1/') && method === 'DELETE'))
const photoIsShown = () => screen.getAllByRole('img').some(img => img.src.includes(encodeURIComponent(PHOTO)))

async function removePhoto() {
  fireEvent.click(await screen.findByRole('button', { name: 'Remove photo' }))
  expect(screen.queryByRole('button', { name: 'Remove photo' })).not.toBeInTheDocument()
}

it('keeps the photo when its removal is discarded', async () => {
  const page = open(REPORT_URL)
  await removePhoto()
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  await screen.findByText('Reports')
  page.unmount()

  open(REPORT_URL)
  await screen.findByRole('button', { name: 'Remove photo' })
  expect(photoIsShown()).toBe(true)
  expect(fileDeletions()).toEqual([])
})

it('keeps the photo when saving its removal fails', async () => {
  open(REPORT_URL)
  await removePhoto()
  database.failWrites = true
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await screen.findByText('Error saving — check connection')
  expect(rows.reports[0].data.photos.before[0].path).toBe(PHOTO)
  expect(fileDeletions()).toEqual([])
})

it('drops the photo from the report when its removal is saved', async () => {
  open(REPORT_URL)
  await removePhoto()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await screen.findByText('Saved')
  expect(rows.reports[0].data.photos.before).toEqual([])
})

it('leaves the mark that photos were purged when a new photo is saved', async () => {
  rows.reports[0].photos_purged_at = '2026-11-01T08:00:00Z'
  open(REPORT_URL)
  fireEvent.change(await screen.findByDisplayValue('Roof A'), { target: { value: 'Roof B' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await screen.findByText('Saved')
  expect(rows.reports[0].photos_purged_at).toBe('2026-11-01T08:00:00Z')
})

it('keeps the files of a report that could not be deleted', async () => {
  open('/clients/c1/sites/s1')
  await screen.findByText('Roof A')
  database.failWrites = true
  vi.useFakeTimers()
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  fireEvent.click(screen.getAllByRole('button', { name: 'Delete' }).at(-1))
  await act(() => vi.advanceTimersByTimeAsync(6000))
  expect(requests.some(({ method, url }) => method === 'DELETE' && url.includes('/rest/v1/reports'))).toBe(true)
  expect(fileDeletions()).toEqual([])
})

it('keeps the files of a client that could not be deleted', async () => {
  open('/clients/c1')
  await screen.findByText('Properties')
  fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0])
  database.failWrites = true
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(requests.some(({ method, url }) => method === 'DELETE' && url.includes('/rest/v1/clients'))).toBe(true))
  expect(fileDeletions()).toEqual([])
})
