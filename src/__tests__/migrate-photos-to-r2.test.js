// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import migratePhotos from '../../api/migrate-photos-to-r2.js'
import { call, installFakeStores, removeFakeStores } from './fakeStores.js'

const PHOTO = 'client/report/before/photo.jpg'
const photo = await sharp({ create: { width: 800, height: 800, channels: 3, background: 'red', noise: { type: 'gaussian', mean: 128, sigma: 30 } } }).jpeg().toBuffer()
const half = photo.subarray(0, photo.length / 2)
let stores

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  stores = installFakeStores()
  stores.reports.push({ id: 'report', photos_purged_at: null, data: { photos: { before: [{ path: PHOTO }] } } })
})

afterEach(() => {
  removeFakeStores()
  expect(stores.deletions).toEqual([])
})

const run = () => call(migratePhotos, { authorization: 'Bearer cron-secret' })

it('copies a photo once and leaves the original alone', async () => {
  stores.photoBucket.set(PHOTO, () => new Response(photo, { headers: { 'Content-Type': 'image/jpeg' } }))
  expect((await run()).body).toMatchObject({ migrated: 1, failed: 0, remaining: 0 })
  expect(stores.r2.has(`photos/${PHOTO}`)).toBe(true)
  expect((await run()).body).toMatchObject({ attempted: 0, remaining: 0 })
})

it('also copies the photos of a report that is marked purged but still has them', async () => {
  stores.reports[0].photos_purged_at = '2026-11-01T08:00:00Z'
  stores.photoBucket.set(PHOTO, () => new Response(photo))
  expect((await run()).body).toMatchObject({ migrated: 1, remaining: 0 })
})

it.each([
  ['an empty 204', () => new Response(null, { status: 204 })],
  ['an empty 200', () => new Response('')],
  ['half a photo in a 206', () => new Response(half, { status: 206 })],
  ['half a photo in a 200', () => new Response(half)],
  ['a photo shorter than announced', () => new Response(photo, { headers: { 'Content-Length': String(photo.length + 1) } })],
  ['a page instead of a photo', () => new Response('<html></html>')],
])('does not take %s for a copied photo', async (_, answer) => {
  stores.photoBucket.set(PHOTO, answer)
  expect((await run()).body).toMatchObject({ migrated: 0, failed: 1, remaining: 1 })
  expect(stores.r2.size).toBe(0)
})
