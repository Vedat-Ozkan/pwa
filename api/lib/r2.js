import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

let client

export function isR2Configured() {
  return Boolean(
    process.env.R2_ACCOUNT_ID &&
    process.env.R2_ACCESS_KEY_ID &&
    process.env.R2_SECRET_ACCESS_KEY &&
    process.env.R2_BUCKET_NAME
  )
}

function getClient() {
  if (!isR2Configured()) throw new Error('Missing R2 configuration')
  if (!client) {
    client = new S3Client({
      region: 'auto',
      endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
      },
      // The SDK's default checksums put an empty-body CRC32 into presigned PUT
      // URLs, so R2 rejects every browser upload.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    })
  }
  return client
}

export async function uploadR2Pdf(key, body) {
  return getClient().send(new PutObjectCommand({
    Bucket: process.env.R2_BUCKET_NAME,
    Key: key,
    Body: body,
    ContentType: 'application/pdf',
    CacheControl: 'private, max-age=3600',
  }))
}

export async function getR2PdfUrl(key, expiresIn = 7 * 24 * 3600) {
  return getSignedUrl(
    getClient(),
    new GetObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: key }),
    { expiresIn }
  )
}

async function listR2Objects(prefix) {
  const objects = []
  let continuationToken

  do {
    const page = await getClient().send(new ListObjectsV2Command({
      Bucket: process.env.R2_BUCKET_NAME,
      ContinuationToken: continuationToken,
      Prefix: prefix,
    }))
    objects.push(...(page.Contents ?? []))
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
  } while (continuationToken)

  return objects
}

export async function findR2Pdf(key) {
  return (await listR2Objects(key)).find(object => object.Key === key)
}

// Report photos share the bucket under photos/, keyed by the same
// {clientId}/{reportId}/{label}/{id} path they had in Supabase Storage.
const PHOTO_PREFIX = 'photos/'

export function listR2Photos(folder = '') {
  return listR2Objects(PHOTO_PREFIX + folder)
}

export async function uploadR2Photo(path, body, contentType) {
  return getClient().send(new PutObjectCommand({
    Bucket: process.env.R2_BUCKET_NAME,
    Key: PHOTO_PREFIX + path,
    Body: body,
    ContentType: contentType,
  }))
}

export async function getR2PhotoUploadUrl(path) {
  return getSignedUrl(
    getClient(),
    new PutObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: PHOTO_PREFIX + path, ContentType: 'image/jpeg' }),
    { expiresIn: 600 }
  )
}

export async function getR2PhotoUrl(path, expiresIn = 3600) {
  return getSignedUrl(
    getClient(),
    new GetObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: PHOTO_PREFIX + path }),
    { expiresIn }
  )
}
