import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import ClientsPage from '../pages/ClientsPage.jsx'

vi.mock('../lib/supabase.js', () => ({
  isConfigured: true,
  supabase: { from: vi.fn() },
}))

import { supabase } from '../lib/supabase.js'

function makeQuery(data) {
  return {
    select: vi.fn(() => ({
      order: vi.fn(() => Promise.resolve({ data, error: null })),
      eq: vi.fn(() => ({ single: vi.fn(() => Promise.resolve({ data: null, error: null })) })),
    })),
    insert: vi.fn(() => Promise.resolve({ error: null })),
    update: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
    delete: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
  }
}

function renderPage() {
  return render(<MemoryRouter><ClientsPage /></MemoryRouter>)
}

describe('ClientsPage', () => {
  beforeEach(() => vi.clearAllMocks())

  it('shows empty state when there are no clients', async () => {
    supabase.from.mockReturnValue(makeQuery([]))
    renderPage()
    await waitFor(() => expect(screen.getByText(/No clients yet/i)).toBeInTheDocument())
  })

  it('renders a card for each client', async () => {
    supabase.from.mockReturnValue(makeQuery([
      { id: '1', client_name: 'Acme Roofing', client_address: '123 Main St', created_at: '2026-01-01' },
      { id: '2', client_name: 'Beta Corp', client_address: null, created_at: '2026-01-02' },
    ]))
    renderPage()
    await waitFor(() => {
      expect(screen.getByText('Acme Roofing')).toBeInTheDocument()
      expect(screen.getByText('Beta Corp')).toBeInTheDocument()
    })
  })

  it('shows the client address when present', async () => {
    supabase.from.mockReturnValue(makeQuery([
      { id: '1', client_name: 'Acme', client_address: '1 Bay St', created_at: '2026-01-01' },
    ]))
    renderPage()
    await waitFor(() => expect(screen.getByText('1 Bay St')).toBeInTheDocument())
  })

  it('opens New Client modal when button is clicked', async () => {
    supabase.from.mockReturnValue(makeQuery([]))
    renderPage()
    await waitFor(() => screen.getByText(/No clients yet/i))
    // Use getByRole to avoid ambiguity with any matching text
    await userEvent.setup().click(screen.getByRole('button', { name: /new client/i }))
    expect(screen.getByText('New Client')).toBeInTheDocument()
  })

  it('closes modal on Cancel', async () => {
    supabase.from.mockReturnValue(makeQuery([]))
    renderPage()
    await waitFor(() => screen.getByText(/No clients yet/i))
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /new client/i }))
    await user.click(screen.getByText('Cancel'))
    expect(screen.queryByText('New Client')).not.toBeInTheDocument()
  })

  it('creates a client and refreshes the list', async () => {
    const clients = []
    supabase.from.mockImplementation(() => ({
      ...makeQuery([...clients]),
      insert: vi.fn((form) => {
        clients.push({ id: 'new-1', ...form })
        return Promise.resolve({ error: null })
      }),
    }))

    renderPage()
    await waitFor(() => screen.getByText(/No clients yet/i))

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /new client/i }))
    await user.type(screen.getByPlaceholderText(/milestone property management/i), 'Fresh Client')
    await user.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(() => expect(screen.getByText('Fresh Client')).toBeInTheDocument())
  })
})
