import { randomUUID } from 'crypto'
import puppeteer from 'puppeteer-core'
import sharp from 'sharp'
import { createClient } from '@supabase/supabase-js'
import { generateReportHTML } from './templates/report-template.js'
import { findR2Pdf, getR2PdfUrl, getR2PhotoUrl, isR2Configured, uploadR2Pdf } from './lib/r2.js'
import { COMPANY_ID } from '../src/lib/constants.js'

// Hosted Chromium binary — match @sparticuz/chromium-min installed version
const CHROMIUM_URL =
  'https://github.com/Sparticuz/chromium/releases/download/v131.0.1/chromium-v131.0.1-pack.tar'

// Photos render around 340px wide in the two-column PDF grid. A 720px copy is
// still just over 2x that display width for zooming, while avoiding bytes the
// PDF cannot use. Uploads are capped at 800px client-side; this also downsizes
// older originals. Done server-side because Supabase image transforms are not
// available on the free plan. Every generated PDF is kept, so its encoding has
// the largest storage impact.
const PHOTO_WIDTH = 720
const PHOTO_QUALITY = 72

async function inlinePhoto(photo) {
  if (photo?.path) photo = { ...photo, url: await getR2PhotoUrl(photo.path) }
  if (!photo?.url) throw new Error('The photo is no longer stored')
  const res = await fetch(photo.url)
  if (!res.ok) throw new Error(`Photo fetch ${res.status}: ${photo.path ?? photo.url}`)
  const input = Buffer.from(await res.arrayBuffer())
  const output = await sharp(input)
    .rotate() // honour EXIF orientation
    .resize({ width: PHOTO_WIDTH, withoutEnlargement: true })
    .jpeg({ quality: PHOTO_QUALITY, mozjpeg: true })
    .toBuffer()
  return { ...photo, url: `data:image/jpeg;base64,${output.toString('base64')}` }
}

async function inlineAllPhotos(data) {
  const groups = data?.photos ?? {}
  const [before, progress, after] = await Promise.all([
    Promise.all((groups.before   ?? []).map(inlinePhoto)),
    Promise.all((groups.progress ?? []).map(inlinePhoto)),
    Promise.all((groups.after    ?? []).map(inlinePhoto)),
  ])
  return { ...data, photos: { before, progress, after } }
}

async function launchBrowser(chromium) {
  if (process.env.VERCEL) {
    return puppeteer.launch({
      args: chromium.args,
      defaultViewport: chromium.defaultViewport,
      executablePath: await chromium.executablePath(CHROMIUM_URL),
      headless: chromium.headless,
    })
  }
  const { default: fullPuppeteer } = await import('puppeteer')
  return fullPuppeteer.launch({ headless: 'new' })
}

async function currentPdfUrl({ pdf_path, pdf_storage, pdf_generated_at, updated_at }) {
  if (!pdf_path || !(new Date(pdf_generated_at) >= new Date(updated_at))) return null
  if (pdf_storage !== 'r2') {
    return `${process.env.VITE_SUPABASE_URL}/storage/v1/object/public/report-pdfs/${pdf_path}?v=${new Date(pdf_generated_at).getTime()}`
  }
  return await findR2Pdf(pdf_path) ? getR2PdfUrl(pdf_path) : null
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  // @sparticuz/chromium-min only extracts system libs (libnss3.so etc.) when
  // it detects AWS Lambda via AWS_EXECUTION_ENV. Vercel reserves AWS_* env
  // vars in dashboard, so set in code then dynamic-import so the module's
  // init-time detection sees it.
  if (!process.env.AWS_EXECUTION_ENV) {
    const nodeMajor = parseInt(process.versions.node.split('.')[0], 10)
    process.env.AWS_EXECUTION_ENV = nodeMajor >= 20
      ? 'AWS_Lambda_nodejs20.x'
      : 'AWS_Lambda_nodejs18.x'
  }
  const { default: chromium } = await import('@sparticuz/chromium-min')

  const { reportId, force } = req.body ?? {}
  if (!reportId) return res.status(400).json({ error: 'reportId is required' })

  if (!process.env.VITE_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(500).json({ error: 'Missing VITE_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY env var' })
  }

  if (!isR2Configured()) {
    return res.status(500).json({ error: 'Missing R2 configuration' })
  }

  // Service role key bypasses RLS — never expose this to the frontend
  const supabase = createClient(
    process.env.VITE_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
  )

  const token = req.headers.authorization?.replace(/^Bearer /, '')
  if (!token || token !== process.env.CRON_SECRET) {
    const { data: { user } = {} } = token ? await supabase.auth.getUser(token) : {}
    if (!user) return res.status(401).json({ error: 'Unauthorized' })
  }

  const { data: report, error } = await supabase
    .from('reports')
    .select('*, job_sites(*, clients(*))')
    .eq('id', reportId)
    .single()

  if (error || !report) {
    console.error('Supabase fetch error:', error)
    return res.status(404).json({ error: 'Report not found', detail: error?.message })
  }

  const reportLabel = report.data?.name || (report.report_date
    ? new Date(report.report_date).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }).replace(/\//g, ' ')
    : 'Draft')
  const filename = `HSX Report ${reportLabel}.pdf`

  try {
    const { data: archive, error: archiveError } = await supabase
      .from('purged_report_archives')
      .select('pdf_path')
      .eq('report_id', report.id)
      .maybeSingle()
    if (archiveError) throw new Error(archiveError.message)
    if (archive) {
      if (!(await findR2Pdf(archive.pdf_path))) {
        return res.status(409).json({ error: 'The archived PDF is missing or empty' })
      }
      return res.status(200).json({ url: await getR2PdfUrl(archive.pdf_path), filename, cached: true, archived: true })
    }

    const url = !force && await currentPdfUrl(report)
    if (url) return res.status(200).json({ url, filename, cached: true })
  } catch (err) {
    console.error(`PDF lookup failed for report ${report.id}:`, err.message)
    return res.status(500).json({ error: 'Could not look up the stored PDF' })
  }

  const site = report.job_sites
  const client = site?.clients
  const protocol = req.headers['x-forwarded-proto'] || 'https'
  const logoSrc = `${protocol}://${req.headers.host}/logo_hsx.png`

  const { data: company } = await supabase
    .from('company_settings').select('*').eq('id', COMPANY_ID).single()

  // Inline all photos as base64 before handing HTML to Puppeteer — avoids
  // sequential network fetches inside the headless browser.
  let dataWithInlinedPhotos
  try {
    dataWithInlinedPhotos = await inlineAllPhotos(report.data)
  } catch (err) {
    console.error(`No PDF for report ${report.id}, a photo could not be loaded:`, err.message)
    return res.status(424).json({ error: 'A photo could not be loaded' })
  }
  const reportForHtml = { ...report, data: dataWithInlinedPhotos }
  const html = generateReportHTML(reportForHtml, client, site, logoSrc, company)

  let browser
  try {
    browser = await launchBrowser(chromium)
    const page = await browser.newPage()

    // All images are inlined, so `load` is sufficient — no need to wait for
    // networkidle0, which was the main source of latency before.
    await page.setContent(html, { waitUntil: 'load', timeout: 25000 })

    const pdf = await page.pdf({
      format: 'Letter',
      printBackground: true,
      margin: { top: '0.5in', right: '0.5in', bottom: '0.5in', left: '0.5in' },
    })

    const pdfBuffer = Buffer.from(pdf)
    const key = `pdfs/${report.id}/${randomUUID()}.pdf`

    await uploadR2Pdf(key, pdfBuffer)

    const update = supabase
      .from('reports')
      .update({
        pdf_path: key,
        pdf_generated_at: new Date().toISOString(),
        pdf_storage: 'r2',
        pdf_migrated_at: null,
      })
      .eq('id', report.id)
      .eq('updated_at', report.updated_at)
    const { data: recorded, error: updErr } = await (report.pdf_path
      ? update.eq('pdf_path', report.pdf_path)
      : update.is('pdf_path', null)
    ).select('id').maybeSingle()
    if (updErr) throw new Error(`Failed to record generated PDF: ${updErr.message}`)

    if (!recorded) {
      const { data: latest } = await supabase
        .from('reports')
        .select('pdf_path, pdf_storage, pdf_generated_at, updated_at')
        .eq('id', report.id)
        .single()
      const url = latest && await currentPdfUrl(latest)
      if (!url) throw new Error('Report changed while its PDF was made')
      return res.status(200).json({ url, filename, cached: true })
    }

    return res.status(200).json({
      url: await getR2PdfUrl(key),
      filename,
      cached: false,
    })
  } catch (err) {
    console.error('PDF generation failed:', err)
    return res.status(500).json({ error: 'PDF generation failed', detail: err?.message })
  } finally {
    await browser?.close()
  }
}
