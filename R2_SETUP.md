# Cloudflare R2 storage setup

Report photos live in a private Cloudflare R2 bucket under `photos/`: the
browser uploads them directly with a signed URL from `/api/photos`. The bucket
root holds archived PDFs named `{reportId}.pdf`, made by a former archive job.
New PDFs go to `pdfs/{reportId}/`, one per saved version of a report. PDFs made
before that may still be in Supabase and are served from there. The app deletes
nothing from either store.

## 1. Create a bucket-scoped API token

In Cloudflare, open **Storage & databases → R2 → Overview → Manage API Tokens**.
Create an account API token with **Object Read & Write** access restricted to
the `hsx-report-pdfs` bucket. Save the Access Key ID and Secret Access Key;
Cloudflare displays the secret only once.

## 2. Add Vercel environment variables

Add these to Production, Preview, and Development as appropriate:

```text
R2_ACCOUNT_ID=<Cloudflare account ID>
R2_ACCESS_KEY_ID=<token access key ID>
R2_SECRET_ACCESS_KEY=<token secret access key>
R2_BUCKET_NAME=hsx-report-pdfs
```

Keep the bucket private. Downloads use presigned URLs, valid for seven days for
PDFs and one hour for photos, so neither a public `r2.dev` URL nor a custom
domain is required.

## 3. Allow browser downloads and photo uploads from the app

Open the bucket's **Settings → CORS Policy → Add CORS policy** and replace the
example production origin with the app's real URL (with no trailing slash):

```json
[
  {
    "AllowedOrigins": [
      "https://YOUR-APP-DOMAIN",
      "http://localhost:5173"
    ],
    "AllowedMethods": ["GET", "HEAD", "PUT"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": ["Content-Length", "ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

The bucket stays private; CORS only permits the browser to use an otherwise
valid signed URL.

## 4. Apply the database migration

Run `supabase/supabase-migration-r2-pdf-storage.sql` in the Supabase SQL Editor before
deploying the application changes.

## 5. Move existing photos to R2

Photos uploaded before the switch are still in Supabase's `report-photos`
bucket and will not load until copied. Right after deploying, open the
project's **Settings → Cron Jobs** in Vercel and press **Run** on
`/api/migrate-photos-to-r2` until its response shows `remaining: 0`. The job
also runs daily to catch photos uploaded by PWA clients that were still on the
old version; remove it from `vercel.json` once those runs report nothing to
move. It copies only; the originals stay in Supabase.

Never paste R2 credentials or `CRON_SECRET` into source control or chat.
