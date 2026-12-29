// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import generatePdf from '../../api/generate-pdf.js'
import regeneratePdfs from '../../api/regenerate-pdfs.js'
import { call, installFakeStores, removeFakeStores } from './fakeStores.js'

vi.mock('puppeteer', () => ({
  default: { launch: async () => ({
    newPage: async () => {
      let findings
      return {
        setContent: async html => { findings = html.match(/findings-\w+/)?.[0] },
        pdf: async () => Buffer.from(`%PDF ${findings}`),
      }
    },
    close: async () => {},
  }) },
}))

const CLIENT = '11111111-1111-4111-8111-111111111111'
const REPORT = '33333333-3333-4333-8333-333333333333'
const ARCHIVE = `${REPORT}.pdf`
const OLD_PHOTO = `${CLIENT}/${REPORT}/before/44444444-4444-4444-8444-444444444444.jpg`
const NEW_PHOTO = `${CLIENT}/${REPORT}/after/55555555-5555-4555-8555-555555555555.jpg`
const PLACEHOLDER = { caption: 'Drain', purged: true }

let stores
let report

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  stores = installFakeStores()
  stores.photoContent = () => sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).jpeg().toBuffer()
  stores.users.set('crew-token', { id: 'crew' })
  report = {
    id: REPORT,
    job_sites: { client_id: CLIENT, clients: { client_name: 'Acme' } },
    data: { findings: 'findings-first', photos: { before: [{ path: OLD_PHOTO, caption: '' }], progress: [], after: [] } },
    updated_at: '2026-10-01T10:00:00.123456+00:00',
    photos_purged_at: null,
    pdf_path: ARCHIVE,
    pdf_generated_at: '2026-10-01T10:01:00+00:00',
    pdf_storage: 'supabase',
  }
  stores.reports.push(report)
  stores.r2.set(`photos/${OLD_PHOTO}`, '2026-10-01T09:00:00Z')
})

afterEach(() => {
  removeFakeStores()
  expect(stores.deletions).toEqual([])
})

const requestPdf = ({ authorization = 'Bearer crew-token', force } = {}) =>
  call(generatePdf, { method: 'POST', authorization, body: { reportId: REPORT, force } })

function edit(findings, updated_at) {
  report.data.findings = findings
  report.updated_at = updated_at
}

function archivePdf() {
  stores.r2.set(ARCHIVE, '2026-10-08T08:30:00Z')
  report.pdf_storage = 'r2'
}

function purgePhotos() {
  archivePdf()
  stores.r2.delete(`photos/${OLD_PHOTO}`)
  report.data.photos.before = [PLACEHOLDER]
  report.photos_purged_at = '2026-11-01T08:00:00Z'
}

function addNewPhoto() {
  stores.r2.set(`photos/${NEW_PHOTO}`, '2026-11-05T10:00:00Z')
  report.data.photos.after = [{ path: NEW_PHOTO, caption: '' }]
  edit('findings-second', '2026-11-05T10:00:00+00:00')
}

function expectArchive(response) {
  expect(response).toMatchObject({ status: 200, body: { archived: true } })
  expect(new URL(response.body.url).pathname).toBe(`/${ARCHIVE}`)
  expect(new URL(response.body.url).hostname).toContain('r2.cloudflarestorage.com')
  expect(stores.pdfs.size).toBe(0)
  expect(stores.r2.get(ARCHIVE)).toBe('2026-10-08T08:30:00Z')
}

const storedPdf = response => stores.pdfs.get(new URL(response.body.url).pathname.slice(1))

it.each(['', 'Bearer undefined', 'Bearer ', 'Bearer expired-token'])('refuses a PDF request with authorization "%s"', async (authorization) => {
  const response = await requestPdf({ authorization })
  expect(response).toMatchObject({ status: 401, body: { error: 'Unauthorized' } })
})

it('refuses "Bearer undefined" when CRON_SECRET is not set', async () => {
  vi.stubEnv('CRON_SECRET', undefined)
  expect((await requestPdf({ authorization: 'Bearer undefined' })).status).toBe(401)
})

it.each(['Bearer crew-token', 'Bearer cron-secret'])('returns the stored PDF for %s', async (authorization) => {
  const response = await requestPdf({ authorization })
  expect(response).toMatchObject({ status: 200, body: { cached: true } })
  expect(response.body.url).toContain(`/report-pdfs/${ARCHIVE}?`)
})

it('regeneration signs its PDF requests with the cron secret', async () => {
  const response = await call(regeneratePdfs, { authorization: 'Bearer cron-secret' })
  expect(response.body).toEqual({ checked: 1, regenerated: 1, failed: 0 })
  expect(stores.otherRequests).toEqual([
    { url: 'https://app.test/api/generate-pdf', authorization: 'Bearer cron-secret', body: { reportId: REPORT, force: true } },
  ])
})

it.each([false, true])('returns the archived PDF of a purged report (force: %s)', async (force) => {
  purgePhotos()
  edit('findings-second', '2026-11-05T10:00:00+00:00')
  expectArchive(await requestPdf({ force }))
})

it('returns the archived PDF when an old app version cleared the purge mark and every placeholder', async () => {
  purgePhotos()
  addNewPhoto()
  report.photos_purged_at = null
  report.data.photos.before = []
  expectArchive(await requestPdf({ force: true }))
  expect(stores.r2.has(`photos/${NEW_PHOTO}`)).toBe(true)
})

it('returns the archived PDF when only the purge mark is left', async () => {
  purgePhotos()
  edit('findings-second', '2026-11-05T10:00:00+00:00')
  report.data.photos.before = []
  stores.r2.set(`photos/${OLD_PHOTO}`, '2026-10-01T09:00:00Z')
  expectArchive(await requestPdf())
})

it('returns the archived PDF when the report row points elsewhere', async () => {
  purgePhotos()
  Object.assign(report, { pdf_storage: 'supabase', pdf_path: `${REPORT}/1.pdf`, pdf_generated_at: '2026-12-01T10:00:00+00:00' })
  expectArchive(await requestPdf())
})

it('makes no PDF when the archive cannot be looked up', async () => {
  purgePhotos()
  edit('findings-second', '2026-11-05T10:00:00+00:00')
  stores.failR2 = name => name === 'ListObjectsV2Command'
  expect((await requestPdf()).status).toBe(500)
  expect(stores.pdfs.size).toBe(0)
  expect(report.pdf_storage).toBe('r2')
})

it('makes a new PDF beside the archive while the photos are still there', async () => {
  archivePdf()
  addNewPhoto()
  const response = await requestPdf()
  expect(response).toMatchObject({ status: 200, body: { cached: false } })
  expect(storedPdf(response)).toBe('%PDF findings-second')
  expect(stores.r2.has(ARCHIVE)).toBe(true)
  expect(report.pdf_storage).toBe('r2')
  const next = await requestPdf()
  expect(next.body.cached).toBe(true)
  expect(storedPdf(next)).toBe('%PDF findings-second')
})

it('stores a new PDF in its own R2 folder and signs a link that lasts a week', async () => {
  edit('findings-second', '2026-10-02T10:00:00+00:00')
  const response = await requestPdf()
  expect([...stores.pdfs.keys()]).toEqual([`pdfs/${REPORT}/${Date.parse('2026-10-02T10:00:00Z')}.pdf`])
  expect(report).toMatchObject({ pdf_storage: 'r2', pdf_path: [...stores.pdfs.keys()][0] })
  expect(new URL(response.body.url).searchParams.get('X-Amz-Expires')).toBe('604800')

  const next = await requestPdf()
  expect(next.body.cached).toBe(true)
  expect(storedPdf(next)).toBe('%PDF findings-second')
})

it('says so when R2 is not configured, and makes no PDF', async () => {
  edit('findings-second', '2026-10-02T10:00:00+00:00')
  vi.stubEnv('R2_BUCKET_NAME', '')
  expect(await requestPdf()).toMatchObject({ status: 500, body: { error: 'Missing R2 configuration' } })
  expect(report.pdf_path).toBe(ARCHIVE)
})

it('makes a new PDF when the row says archived but the archive is gone', async () => {
  archivePdf()
  stores.r2.delete(ARCHIVE)
  expect(storedPdf(await requestPdf())).toBe('%PDF findings-first')
})

it('keeps the PDF of the last edit when an older one finishes later', async () => {
  edit('findings-second', '2026-10-02T10:00:00+00:00')
  let release
  const held = new Promise(resolve => { release = resolve })
  let uploading
  const started = new Promise(resolve => { uploading = resolve })
  stores.beforePdfUpload = async (pdf) => {
    if (pdf !== '%PDF findings-second') return
    uploading()
    await held
  }
  const older = requestPdf()
  await started
  edit('findings-third', '2026-10-03T10:00:00+00:00')
  const newer = await requestPdf()
  release()

  expect((await older).status).toBe(500)
  expect(storedPdf(newer)).toBe('%PDF findings-third')
  const next = await requestPdf()
  expect(next.body.cached).toBe(true)
  expect(storedPdf(next)).toBe('%PDF findings-third')
})

it('gives two simultaneous requests the same current PDF', async () => {
  edit('findings-second', '2026-10-02T10:00:00+00:00')
  const responses = await Promise.all([requestPdf(), requestPdf()])
  expect(responses.map(storedPdf)).toEqual(['%PDF findings-second', '%PDF findings-second'])
  expect(stores.pdfs.size).toBe(1)
})

it.each([
  ['a photo that cannot be fetched', () => stores.missingFiles.add(`photos/${OLD_PHOTO}`)],
  ['a purged photo without an archive', () => { report.data.photos.before = [PLACEHOLDER] }],
])('makes no PDF with %s, and keeps the earlier one', async (_, breakPhoto) => {
  edit('findings-second', '2026-10-02T10:00:00+00:00')
  breakPhoto()
  expect((await requestPdf()).status).toBe(424)
  expect(stores.pdfs.size).toBe(0)
  expect(report).toMatchObject({ pdf_path: ARCHIVE, pdf_generated_at: '2026-10-01T10:01:00+00:00' })
})
