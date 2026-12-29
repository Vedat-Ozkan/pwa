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
const REPORT = 'abcd3333-3333-4333-8333-333333333333'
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

const requestPdf = ({ authorization = 'Bearer crew-token', force, reportId = REPORT } = {}) =>
  call(generatePdf, { method: 'POST', authorization, body: { reportId, force } })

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
  stores.purged_report_archives.push({ report_id: REPORT, pdf_path: ARCHIVE })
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

it('returns the archived PDF when a forgotten upload from before the archive is still in R2', async () => {
  purgePhotos()
  addNewPhoto()
  report.photos_purged_at = null
  report.data.photos.before = []
  stores.r2.set(`photos/${CLIENT}/${REPORT}/before/66666666-6666-4666-8666-666666666666.jpg`, '2026-10-01T09:00:00Z')
  expectArchive(await requestPdf({ force: true }))
})

it('returns the archived PDF for a report id in capitals', async () => {
  purgePhotos()
  expectArchive(await requestPdf({ reportId: REPORT.toUpperCase() }))
})

it.each([
  ['empty', () => stores.emptyFiles.add(ARCHIVE)],
  ['absent', () => stores.r2.delete(ARCHIVE)],
])('refuses to serve an %s archive, and makes no PDF in its place', async (_, breakArchive) => {
  purgePhotos()
  report.data.photos.before = []
  breakArchive()
  expect(await requestPdf()).toMatchObject({ status: 409, body: { error: 'The archived PDF is missing or empty' } })
  expect(stores.pdfs.size).toBe(0)
})

it('returns the archived PDF when the report row points elsewhere', async () => {
  purgePhotos()
  Object.assign(report, { pdf_storage: 'supabase', pdf_path: `${REPORT}/1.pdf`, pdf_generated_at: '2026-12-01T10:00:00+00:00' })
  expectArchive(await requestPdf())
})

it.each([
  ['the list of archives', () => { stores.failDatabase = ({ table }) => table === 'purged_report_archives' }],
  ['R2', () => { stores.failR2 = name => name === 'ListObjectsV2Command' }],
])('makes no PDF when %s cannot be read', async (_, breakLookup) => {
  purgePhotos()
  report.data.photos.before = []
  breakLookup()
  expect((await requestPdf()).status).toBe(500)
  expect(stores.pdfs.size).toBe(0)
  expect(report.pdf_path).toBe(ARCHIVE)
})

it.each([
  ['its photos were copied to R2 after archiving', () => stores.r2.set(`photos/${OLD_PHOTO}`, '2026-10-10T09:00:00Z')],
  ['it got its first photo after archiving', () => { stores.r2.delete(`photos/${OLD_PHOTO}`); report.data.photos.before = [] }],
])('makes a new PDF of an archived report when %s', async (_, arrange) => {
  archivePdf()
  arrange()
  addNewPhoto()
  expect(storedPdf(await requestPdf())).toBe('%PDF findings-second')
  expect(stores.r2.has(ARCHIVE)).toBe(true)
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

it.each([
  ['with photos and a PDF', () => archivePdf()],
  ['with photos and no PDF', () => Object.assign(report, { pdf_path: null, pdf_generated_at: null })],
  ['without photos', () => { archivePdf(); report.data.photos.before = [] }],
])('treats a report marked purged that lost nothing, %s, like any other', async (_, arrange) => {
  arrange()
  report.photos_purged_at = '2026-11-01T08:00:00Z'
  const hadArchive = stores.r2.has(ARCHIVE)
  const opened = await requestPdf()
  expect(opened.body).toMatchObject({ cached: hadArchive })
  expect(opened.body.archived).toBeUndefined()

  addNewPhoto()
  report.pdf_generated_at = null
  expect(storedPdf(await requestPdf())).toBe('%PDF findings-second')
  expect(stores.r2.has(ARCHIVE)).toBe(hadArchive)
})

it('stores a new PDF in its own R2 folder and signs a link that lasts a week', async () => {
  edit('findings-second', '2026-10-02T10:00:00+00:00')
  const response = await requestPdf({ reportId: REPORT.toUpperCase() })
  expect([...stores.pdfs.keys()]).toEqual([expect.stringMatching(new RegExp(`^pdfs/${REPORT}/[0-9a-f-]{36}\\.pdf$`))])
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

function holdUpload(content) {
  const held = {}
  const released = new Promise(resolve => { held.release = resolve })
  held.started = new Promise((resolve) => {
    stores.beforePdfUpload = async (pdf) => {
      if (pdf !== content || held.used) return
      held.used = true
      resolve()
      await released
    }
  })
  return held
}

it.each([
  ['a day', '2026-10-02T10:00:00+00:00', '2026-10-03T10:00:00+00:00'],
  ['half a millisecond', '2026-10-02T10:00:00.1234+00:00', '2026-10-02T10:00:00.1239+00:00'],
])('keeps the PDF of the last edit, %s later, when an older one finishes last', async (_, first, second) => {
  edit('findings-second', first)
  const upload = holdUpload('%PDF findings-second')
  const older = requestPdf()
  await upload.started
  edit('findings-third', second)
  const newer = await requestPdf()
  upload.release()

  expect(storedPdf(newer)).toBe('%PDF findings-third')
  expect(storedPdf(await older)).toBe('%PDF findings-third')
  const next = await requestPdf()
  expect(next.body.cached).toBe(true)
  expect(storedPdf(next)).toBe('%PDF findings-third')
})

it('gives no PDF when the report was saved while it was made and has no newer one yet', async () => {
  edit('findings-second', '2026-10-02T10:00:00+00:00')
  const upload = holdUpload('%PDF findings-second')
  const older = requestPdf()
  await upload.started
  edit('findings-third', '2026-10-03T10:00:00+00:00')
  upload.release()
  expect((await older).status).toBe(500)
  expect(report.pdf_path).toBe(ARCHIVE)
})

it('gives a slower request for the same version the PDF that was recorded first', async () => {
  edit('findings-second', '2026-10-02T10:00:00+00:00')
  const upload = holdUpload('%PDF findings-second')
  const slower = requestPdf()
  await upload.started
  const winner = await requestPdf()
  upload.release()
  expect(new URL((await slower).body.url).pathname).toBe(new URL(winner.body.url).pathname)
  expect(report.pdf_path).toBe(new URL(winner.body.url).pathname.slice(1))
})

it('leaves the current PDF untouched when a forced one cannot be recorded', async () => {
  edit('findings-second', '2026-10-02T10:00:00+00:00')
  const current = (await requestPdf()).body.url
  report.data.findings = 'findings-other'
  stores.failDatabase = ({ method }) => method === 'PATCH'
  expect((await requestPdf({ force: true })).status).toBe(500)
  const next = await requestPdf()
  expect(new URL(next.body.url).pathname).toBe(new URL(current).pathname)
  expect(storedPdf(next)).toBe('%PDF findings-second')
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
