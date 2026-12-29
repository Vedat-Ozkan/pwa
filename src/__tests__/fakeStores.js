import { vi } from 'vitest'
import { S3Client } from '@aws-sdk/client-s3'

const SUPABASE_URL = 'https://fake.supabase.co'

function matches(row, column, condition) {
  const value = row[column] ?? null
  if (condition === 'is.null') return value === null
  if (condition === 'not.is.null') return value !== null
  if (condition.startsWith('eq.')) return String(value).toLowerCase() === condition.slice(3).toLowerCase()
  throw new Error(`Fake database cannot filter ${column}=${condition}`)
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

export function installFakeStores() {
  const stores = {
    reports: [],
    purged_report_archives: [],
    failDatabase: () => false,
    emptyFiles: new Set(),
    r2: new Map(),
    pdfs: new Map(),
    photoBucket: new Map(),
    users: new Map(),
    deletions: [],
    otherRequests: [],
    missingFiles: new Set(),
    photoContent: () => '',
    failR2: () => false,
    beforePdfUpload: () => {},
  }

  function database(table, request, url, body) {
    if (stores.failDatabase({ table, method: request.method })) return json({ message: 'database unavailable' }, 500)
    const filters = [...url.searchParams].filter(([key]) => key !== 'select')
    const rows = stores[table].filter(row => filters.every(([column, condition]) => matches(row, column, condition)))
    if (request.method === 'PATCH') rows.forEach(row => Object.assign(row, body))
    const answer = structuredClone(rows)
    if (!request.headers.get('Accept')?.includes('vnd.pgrst.object')) return json(answer)
    if (answer.length === 1) return json(answer[0])
    return json({ code: 'PGRST116', message: 'Not a single row', details: `The result contains ${answer.length} rows` }, 406)
  }

  async function fakeFetch(input, init) {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const path = decodeURIComponent(url.pathname)
    if (request.method === 'DELETE') stores.deletions.push(path)
    const text = await request.text()
    const body = text && request.headers.get('Content-Type')?.includes('json') ? JSON.parse(text) : undefined
    if (url.hostname.endsWith('.r2.cloudflarestorage.com')) {
      return stores.missingFiles.has(path.slice(1)) ? new Response('', { status: 404 }) : new Response(await stores.photoContent())
    }
    if (url.origin !== SUPABASE_URL) {
      stores.otherRequests.push({ url: request.url, authorization: request.headers.get('Authorization'), body })
      return json({})
    }
    if (path === '/rest/v1/company_settings') return json({ id: 1, company_name: 'HSX' })
    const table = path.replace('/rest/v1/', '')
    if (['reports', 'purged_report_archives'].includes(table)) return database(table, request, url, body)
    if (path === '/auth/v1/user') {
      const user = stores.users.get(request.headers.get('Authorization').replace('Bearer ', ''))
      return user ? json(user) : json({ message: 'invalid token' }, 401)
    }
    const photoDownload = '/storage/v1/object/public/report-photos/'
    if (path.startsWith(photoDownload)) return stores.photoBucket.get(path.slice(photoDownload.length))()
    throw new Error(`Fake Supabase does not know ${request.method} ${path}`)
  }

  async function fakeR2(command) {
    const name = command.constructor.name
    if (name.startsWith('Delete')) stores.deletions.push(command.input)
    if (stores.failR2(name)) throw new Error('R2 unavailable')
    if (name === 'ListObjectsV2Command') {
      const files = [...stores.r2].filter(([key]) => key.startsWith(command.input.Prefix))
      return { Contents: files.map(([Key, modified]) => ({ Key, LastModified: new Date(modified), Size: stores.emptyFiles.has(Key) ? 0 : 1000 })) }
    }
    if (name === 'PutObjectCommand') {
      const { Key, Body, ContentType } = command.input
      if (ContentType === 'application/pdf') {
        await stores.beforePdfUpload(String(Body))
        stores.pdfs.set(Key, String(Body))
      }
      stores.r2.set(Key, new Date().toISOString())
      return {}
    }
    throw new Error(`Fake R2 does not know ${name}`)
  }

  vi.stubEnv('VITE_SUPABASE_URL', SUPABASE_URL)
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key')
  vi.stubEnv('CRON_SECRET', 'cron-secret')
  vi.stubEnv('R2_ACCOUNT_ID', 'account')
  vi.stubEnv('R2_ACCESS_KEY_ID', 'key')
  vi.stubEnv('R2_SECRET_ACCESS_KEY', 'secret')
  vi.stubEnv('R2_BUCKET_NAME', 'bucket')
  vi.stubGlobal('fetch', fakeFetch)
  vi.spyOn(S3Client.prototype, 'send').mockImplementation(fakeR2)
  return stores
}

export function removeFakeStores() {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
}

export async function call(handler, { method = 'GET', authorization, query = {}, body } = {}) {
  const response = { status: 200, headers: {} }
  const res = {
    status(code) { response.status = code; return res },
    json(value) { response.body = value; return res },
    setHeader(name, value) { response.headers[name] = value; return res },
    redirect(code, location) { response.status = code; response.location = location; return res },
  }
  await handler({ method, headers: { host: 'app.test', authorization }, query, body }, res)
  return response
}
