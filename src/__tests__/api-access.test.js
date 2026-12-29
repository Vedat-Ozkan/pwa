// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import migratePhotos from '../../api/migrate-photos-to-r2.js'
import regeneratePdfs from '../../api/regenerate-pdfs.js'
import photos from '../../api/photos.js'
import { call, installFakeStores, removeFakeStores } from './fakeStores.js'

const CLIENT = 'a1b2c3d4-1111-4111-8111-111111111111'
const REPORT = 'a1b2c3d4-2222-4222-8222-222222222222'
const PHOTO = 'a1b2c3d4-3333-4333-8333-333333333333'
const folder = `${CLIENT}/${REPORT}`

beforeEach(() => {
  installFakeStores().users.set('crew-token', { id: 'crew' })
})

afterEach(removeFakeStores)

const cronRoutes = [
  ['migrate-photos-to-r2', migratePhotos],
  ['regenerate-pdfs', regeneratePdfs],
]

it.each(cronRoutes)('%s refuses every caller when CRON_SECRET is not set', async (_, handler) => {
  vi.stubEnv('CRON_SECRET', undefined)
  expect((await call(handler, { authorization: 'Bearer undefined' })).status).toBe(401)
  vi.stubEnv('CRON_SECRET', '')
  expect((await call(handler, { authorization: 'Bearer ' })).status).toBe(401)
})

it.each(cronRoutes)('%s accepts the cron secret and refuses anything else', async (_, handler) => {
  expect((await call(handler, { authorization: 'Bearer cron-secret' })).status).toBe(200)
  expect((await call(handler, { authorization: 'Bearer wrong' })).status).toBe(401)
  expect((await call(handler)).status).toBe(401)
})

const readPhoto = path => call(photos, { query: { path } })
const uploadPhoto = (path, authorization = 'Bearer crew-token') => call(photos, { method: 'POST', authorization, body: { action: 'upload', path } })

it.each([
  `${folder}/before/${PHOTO}.jpg`,
  `${folder}/progress/${PHOTO}.jpg`,
  `${folder}/after/${PHOTO}.webp`,
])('serves and accepts the photo path %s', async (path) => {
  const read = await readPhoto(path)
  expect(read.status).toBe(302)
  expect(new URL(read.location).pathname).toBe(`/photos/${path}`)
  const upload = await uploadPhoto(path)
  expect(upload.status).toBe(200)
  expect(new URL(upload.body.url).pathname).toBe(`/photos/${path}`)
})

it.each([
  undefined,
  '',
  [`${folder}/before/${PHOTO}.jpg`],
  `../${REPORT}.pdf`,
  `${folder}/before/../../../${REPORT}.pdf`,
  `${folder}/before/${PHOTO}.html`,
  `${folder}/before/${PHOTO}.jpg/extra`,
  `${folder}/before/${PHOTO}.jpg\n`,
  `${folder}/other/${PHOTO}.jpg`,
  `${folder}/before/photo.jpg`,
  `/${folder}/before/${PHOTO}.jpg`,
])('refuses the photo path %j', async (path) => {
  expect((await readPhoto(path)).status).toBe(400)
  expect((await uploadPhoto(path)).status).toBe(400)
})

it('refuses photo uploads without a sign-in', async () => {
  expect((await uploadPhoto(`${folder}/before/${PHOTO}.jpg`, 'Bearer undefined')).status).toBe(401)
})

it('no longer deletes photos, also not for phones on an older version', async () => {
  const response = await call(photos, { method: 'POST', authorization: 'Bearer crew-token', body: { action: 'delete', paths: [`${folder}/before/${PHOTO}.jpg`] } })
  expect(response.status).toBe(400)
})
