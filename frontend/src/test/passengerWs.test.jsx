import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PreferencesProvider } from '../context/PreferencesContext'
import { PassengerValidationSection } from '../pages/sections/PassengerValidationSection'
import * as apiService from '../services/apiService'
import { wsService } from '../services/wsService'

vi.mock('../services/apiService', () => ({
  getPassengerValidationsPaged: vi.fn(),
}))

function renderSection() {
  return render(
    <PreferencesProvider>
      <PassengerValidationSection validations={[]} onRefresh={vi.fn()} />
    </PreferencesProvider>
  )
}

describe('PassengerValidationSection real-time WebSocket updates', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiService.getPassengerValidationsPaged.mockResolvedValue({
      total: 1,
      page: 1,
      limit: 25,
      summary: {
        total: 1,
        valid_count: 1,
        invalid_count: 0,
        single_count: 1,
        group_count: 0,
      },
      items: [
        {
          id: 100,
          message_id: 'init-100',
          bus_id: '001',
          username: 'TEST001',
          passenger_name: 'INITIAL',
          status_code: '201',
          is_valid: true,
          validation_reason: 'Ticket verified successfully',
          raw_payload: '201001#INITIAL#1#TEST001',
          ticket_count: 1,
          ticket_type: 'single',
          received_at: new Date().toISOString(),
        },
      ],
    })
  })

  it('prepends new valid/invalid records, updates counts, and deduplicates events without manual refresh', async () => {
    renderSection()
    await waitFor(() => expect(screen.getByText('INITIAL')).toBeInTheDocument())

    const newGroupRecord = {
      id: 101,
      message_id: 'ws-101',
      bus_id: '001',
      username: 'TEST001',
      passenger_name: 'LIVE_GROUP',
      status_code: '201',
      is_valid: true,
      validation_reason: 'Group ticket verified successfully (count=2)',
      raw_payload: '201001#LIVE_GROUP#2#TEST001',
      ticket_count: 2,
      ticket_type: 'group',
      received_at: new Date().toISOString(),
    }

    act(() => {
      wsService._dispatchEvent({
        event: 'passenger.validation.created',
        event_id: 'evt-1',
        data: { record: newGroupRecord },
      })
      // Duplicate delivery with different event_id must NOT duplicate row or counts
      wsService._dispatchEvent({
        event: 'passenger.validation.created',
        event_id: 'evt-2',
        data: { record: newGroupRecord },
      })
    })

    await waitFor(() => expect(screen.getByText('LIVE_GROUP')).toBeInTheDocument())
    expect(screen.getAllByText('LIVE_GROUP')).toHaveLength(1)
    expect(screen.getByText('1 / 1')).toBeInTheDocument()
  })

  it('respects active outcome filter and does not show non-matching rows', async () => {
    renderSection()
    await waitFor(() => expect(screen.getByText('INITIAL')).toBeInTheDocument())

    // Filter to VALID only
    fireEvent.change(screen.getByLabelText(/validation outcome/i), { target: { value: 'valid' } })
    await waitFor(() => expect(apiService.getPassengerValidationsPaged).toHaveBeenCalledTimes(2))

    act(() => {
      wsService._dispatchEvent({
        event: 'passenger.validation.created',
        event_id: 'evt-invalid-1',
        data: {
          record: {
            id: 102,
            message_id: 'ws-invalid-102',
            bus_id: '001',
            username: 'TEST001',
            passenger_name: 'SHOULD_HIDE',
            status_code: '301',
            is_valid: false,
            validation_reason: 'Validation number 301001 starts with 301 and is rejected',
            raw_payload: '301001#SHOULD_HIDE#1#TEST001',
            ticket_count: 1,
            ticket_type: 'single',
            received_at: new Date().toISOString(),
          },
        },
      })
    })

    expect(screen.queryByText('SHOULD_HIDE')).not.toBeInTheDocument()
  })

  it('silently re-syncs on ws.reconnected', async () => {
    renderSection()
    await waitFor(() => expect(apiService.getPassengerValidationsPaged).toHaveBeenCalledTimes(1))

    act(() => {
      wsService._dispatchEvent({ event: 'ws.reconnected', data: {} })
    })

    await waitFor(() => expect(apiService.getPassengerValidationsPaged).toHaveBeenCalledTimes(2), { timeout: 1000 })
  })
})
