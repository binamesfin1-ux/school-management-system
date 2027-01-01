// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import StudentAbsenceDrawer from './StudentAbsenceDrawer';
import api from '../../api';

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn() }
}));

const student = {
  studentId: 'STU1001',
  firstName: 'Ada',
  lastName: 'Lovelace',
  grade: 11,
  section: 'A'
};

const context = {
  today: '2026-10-24',
  maxReasonLength: 2000,
  maxRangeDays: 366,
  maxFileMb: 5
};

const historyRow = {
  _id: 'req-1',
  requestType: 'leave_permission',
  requestTypeLabel: 'Leave permission',
  reasonCategory: 'family_reasons',
  reasonCategoryLabel: 'Family Reasons',
  fromDate: '2026-11-02',
  toDate: '2026-11-03',
  dates: ['2026-11-02', '2026-11-03'],
  reason: 'Family event',
  status: 'approved',
  createdAt: '2026-10-20T10:00:00.000Z',
  approvedByName: 'Test Teacher',
  reviewedAt: '2026-10-21T10:00:00.000Z',
  attendanceSummary: {
    requestType: 'leave_permission',
    appliedDates: ['2026-11-02', '2026-11-03'],
    skippedDates: { weekends: [], holidays: [] },
    conflicts: [],
    missing: []
  }
};

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ data: { requests: [historyRow], context } });
  api.post.mockResolvedValue({
    data: {
      request: {
        ...historyRow,
        _id: 'req-2',
        requestType: 'absence_explanation',
        requestTypeLabel: 'Absence explanation',
        reasonCategory: 'personal_reasons',
        reasonCategoryLabel: 'Personal Reasons',
        status: 'pending_approval',
        attendanceSummary: null,
        fromDate: '2026-10-20',
        toDate: '2026-10-20',
        dates: ['2026-10-20'],
        reason: 'A personal appointment'
      }
    }
  });
});

afterEach(() => cleanup());

function renderDrawer() {
  const onClose = vi.fn();
  render(<StudentAbsenceDrawer student={student} onClose={onClose} />);
  return { onClose };
}

describe('StudentAbsenceDrawer', () => {
  it('loads the student history and offers both workflows', async () => {
    renderDrawer();

    expect(await screen.findByText(/Ada Lovelace/)).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Explain an Absence/i })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Request Leave Permission/i })).toBeTruthy();
    expect(await screen.findByText('Leave Permission')).toBeTruthy();
    expect(screen.getAllByText('Family Reasons').length).toBeGreaterThan(0);
    expect(screen.getByText(/Attendance updated/i)).toBeTruthy();
  });

  it('submits the canonical explanation fields for the selected student', async () => {
    renderDrawer();
    await screen.findByText(/Ada Lovelace/);

    fireEvent.change(screen.getByLabelText(/Start date/i), { target: { value: '2026-10-20' } });
    fireEvent.change(screen.getByLabelText(/End date/i), { target: { value: '2026-10-20' } });
    fireEvent.change(screen.getByLabelText(/Reason category/i), { target: { value: 'personal_reasons' } });
    fireEvent.change(screen.getByLabelText(/Explanation/i), { target: { value: 'A personal appointment' } });

    const submit = screen.getByRole('button', { name: /Submit absence explanation/i });
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    const [url, body] = api.post.mock.calls[0];
    expect(url).toBe('/absence/student-request');
    expect(body.get('studentId')).toBe('STU1001');
    expect(body.get('requestType')).toBe('absence_explanation');
    expect(body.get('reasonCategory')).toBe('personal_reasons');
    expect(body.get('fromDate')).toBe('2026-10-20');
    expect(body.get('toDate')).toBe('2026-10-20');
    expect(body.get('reason')).toBe('A personal appointment');

    expect(await screen.findByText(/Absence Explanation submitted for Ada Lovelace/i)).toBeTruthy();
  });
});
