import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import ReportPDFPreview from '../components/ReportPDFPreview.jsx'

const PHOTO_MESSAGE = /One of the photos could not be loaded, so no PDF was made/

let status

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', async () => new Response('{}', { status }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function openPreview() {
  render(<ReportPDFPreview form={{ photos: {}, total: '' }} reportId="r1" isNew={false} />)
}

it('tells the crew when a photo keeps the PDF from being made', async () => {
  status = 424
  openPreview()
  expect(await screen.findByText(PHOTO_MESSAGE)).toBeInTheDocument()
})

it('tells the crew when the archived PDF is damaged', async () => {
  status = 409
  openPreview()
  expect(await screen.findByText(/archived PDF of this report is missing or empty/)).toBeInTheDocument()
})

it.each([
  [424, PHOTO_MESSAGE],
  [500, /Could not prepare PDF/],
])('shows the message again when a retry ends in %s', async (failure, message) => {
  status = failure
  openPreview()
  await screen.findByText(message)
  fireEvent.click(screen.getByRole('button', { name: /Download/ }))
  expect(await screen.findByText(message)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Download/ })).toBeEnabled()
})
