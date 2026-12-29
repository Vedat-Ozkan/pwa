# HSX Field Reports

Installable web app (PWA) for HSX Roofing crews to write roof inspection reports on site, attach photos, and export them as PDFs.

## Stack

- React + Vite, `vite-plugin-pwa`
- Supabase (auth, database)
- Vercel serverless functions for PDF generation (Puppeteer)
- Cloudflare R2 for photos and PDFs

## Setup

```bash
npm install
cp .env.example .env.local   # add your Supabase URL and anon key
npm run dev
```

**Fresh database only:** `supabase-setup.sql` starts by dropping all tables. Never run it on a database that is in use. An existing database only needs the files it has not had yet.

For a fresh database, run these files from `supabase/` in the Supabase SQL editor, in this order:

1. `supabase-setup.sql`
2. `supabase-migration-company-properties.sql`
3. `supabase-migration-pdf-cache.sql`
4. `supabase-migration-photo-cleanup.sql`
5. `supabase-migration-pdf-retention.sql`
6. `supabase-migration-r2-pdf-storage.sql`
7. `supabase-migration-storage-limits.sql`
8. `supabase-migration-purged-archives.sql`
9. `supabase-migration-photo-save-edit-date.sql`

`supabase-migration-sites.sql` and `supabase-rls-auth.sql` only applied to older databases; `supabase-setup.sql` already covers them. See [R2_SETUP.md](R2_SETUP.md) for photo and PDF storage.

## Photos and PDFs are never deleted

The app never deletes a photo or a PDF by itself, also not when a photo, report, property or client is removed. The nightly cleanup described in files 4 and 5 no longer exists; only their columns are still used. For reports whose photos that cleanup removed, the archived PDF `{reportId}.pdf` in R2 is the only place the photos still exist. File 8 recorded those reports in `purged_report_archives`, which only the server can read: for them the app always returns the archived PDF and never makes another.

## Scripts

- `npm run dev` – dev server
- `npm run build` – production build
- `npm test` – tests
- `npm run lint` – lint
