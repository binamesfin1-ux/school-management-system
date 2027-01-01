// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, within, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DirectorAbsenceManage from './DirectorAbsenceManage';
import api from '../../api';
import { addDaysKey, monthLabel, shiftMonth, todayKey } from '../../utils/directorLeave';

const mockAuth = vi.hoisted(() => ({ role: 'admin' }));

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  assetUrl: (value) => value
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    session: { role: mockAuth.role, admin_id: 'director-1', school_id: 'school-1' },
    loading: false
  })
}));

const today = todayKey();
const month = today.slice(0, 7);

const pendingRequest = {
  _id: 'r1',
  staffRequesterId: 'staff-1',
  requestedByName: 'Amina Bekele',
  requesterRole: 'subject_teacher',
  requesterDepartment: 'Science',
  type: 'leave',
  reason: 'Family medical appointment out of town.',
  fromDate: addDaysKey(today, 2),
  toDate: addDaysKey(today, 4),
  status: 'pending_approval',
  createdAt: '2026-10-20T08:30:00.000Z',
  canDecide: true,
  fileUrl: ''
};

const secondPending = {
  _id: 'r2',
  staffRequesterId: 'staff-2',
  requestedByName: 'Samuel Tesfaye',
  requesterRole: 'homeroom_teacher',
  requesterDepartment: 'Mathematics',
  type: 'sick_card',
  reason: 'Medical leave supported by a sick card.',
  fromDate: today,
  toDate: addDaysKey(today, 1),
  status: 'pending_approval',
  createdAt: '2026-10-21T10:00:00.000Z',
  canDecide: true,
  fileUrl: '/api/absence/r2/file'
};

const approvedRequest = {
  _id: 'r3',
  staffRequesterId: 'staff-3',
  requestedByName: 'Hanna Girma',
  requesterRole: 'registrar',
  requesterDepartment: 'Administration',
  type: 'reason',
  reason: 'Personal matter.',
  fromDate: addDaysKey(today, -1),
  toDate: addDaysKey(today, 1),
  status: 'approved',
  createdAt: '2026-10-18T09:00:00.000Z',
  reviewedAt: '2026-10-19T09:00:00.000Z',
  approvedByName: 'Test Director',
  staffRemarks: 'Approved.',
  canDecide: false,
  fileUrl: ''
};

const rejectedRequest = {
  _id: 'r4',
  staffRequesterId: 'staff-4',
  requestedByName: 'Dawit Alemu',
  requesterRole: 'subject_teacher',
  requesterDepartment: 'Languages',
  type: 'leave',
  reason: 'Conference travel.',
  fromDate: addDaysKey(today, 7),
  toDate: addDaysKey(today, 8),
  status: 'rejected',
  createdAt: '2026-10-17T09:00:00.000Z',
  reviewedAt: '2026-10-18T09:00:00.000Z',
  approvedByName: 'Test Director',
  staffRemarks: 'Coverage could not be arranged.',
  canDecide: false,
  fileUrl: ''
};

let queueData = [];
let overviewData = null;

function buildOverview(overrides = {}) {
  return {
    summary: {
      total: 4,
      pendingApprovals: 2,
      approvedThisMonth: 3,
      rejectedThisMonth: 1,
      currentlyOnLeave: 1,
      upcomingAbsences: 2,
      approved: 1,
      rejected: 1,
      ...overrides.summary
    },
    month,
    monthStart: `${month}-01`,
    monthEnd: `${month}-31`,
    today,
    upcomingWindowDays: 14,
    calendar: overrides.calendar || [pendingRequest, approvedRequest]
  };
}

function mockNetwork() {
  queueData = [pendingRequest, secondPending, approvedRequest, rejectedRequest];
  overviewData = buildOverview();
  api.get.mockImplementation((url) => {
    if (url === '/absence/all') return Promise.resolve({ data: { requests: queueData } });
    if (url === '/absence/director-overview') return Promise.resolve({ data: overviewData });
    if (url === '/absence/my-requests') return Promise.resolve({ data: { requests: [] } });
    return Promise.resolve({ data: {} });
  });
  api.post.mockImplementation((url, body) => {
    if (url === '/absence/r1/decision' || url === '/absence/r2/decision') {
      const id = url.split('/')[2];
      const status = body.decision === 'approve' ? 'approved' : 'rejected';
      queueData = queueData.map((row) => (
        row._id === id
          ? { ...row, status, canDecide: false, approvedByName: 'Test Director', reviewedAt: '2026-10-23T10:00:00.000Z' }
          : row
      ));
      overviewData = buildOverview({ summary: { total: 4, pendingApprovals: 1, approvedThisMonth: 4, rejectedThisMonth: 1 } });
      return Promise.resolve({
        data: {
          request: {
            _id: id,
            status,
            approvedByName: 'Test Director',
            reviewedAt: '2026-10-23T10:00:00.000Z',
            staffRemarks: body.remarks || '',
            rejectionReason: status === 'rejected' ? body.remarks || '' : ''
          }
        }
      });
    }
    if (url === '/absence/staff-request') {
      return Promise.resolve({ data: { request: { _id: 'mine-1', status: 'pending_approval' } } });
    }
    return Promise.resolve({ data: {} });
  });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/admin/absence']}>
      <DirectorAbsenceManage />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuth.role = 'admin';
  mockNetwork();
});

afterEach(() => cleanup());

describe("Director's Leave & Absence management", () => {
  it('renders the management workspace, real metrics and the approval queue', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Leave & Absence Management' })).toBeTruthy();
    expect(screen.getByText('Review staff leave requests, manage approvals, and monitor upcoming absences.')).toBeTruthy();
    expect(screen.queryByText('Ask for leave or absence')).toBeNull();

    const pendingMetric = screen.getByRole('button', { name: /^Pending approvals/ });
    await waitFor(() => expect(within(pendingMetric).getByText('2')).toBeTruthy());
    expect(within(screen.getByRole('button', { name: /^Approved this month/ })).getByText('3')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /^Currently on leave/ })).getByText('1')).toBeTruthy();

    expect(await screen.findByText('Amina Bekele')).toBeTruthy();
    expect(screen.getByText('Samuel Tesfaye')).toBeTruthy();
    expect(screen.getByText(/Science/)).toBeTruthy();
    expect(screen.getAllByText('Pending approval').length).toBeGreaterThan(0);
    expect(api.get).toHaveBeenCalledWith('/absence/all', { params: { scope: 'incoming' } });
    expect(api.get).toHaveBeenCalledWith('/absence/director-overview', { params: { month } });
  });

  it('filters by staff name, leave type and status without inventing rows', async () => {
    renderPage();
    await screen.findByText('Amina Bekele');

    fireEvent.change(screen.getByLabelText('Search leave requests'), { target: { value: 'Samuel' } });
    await waitFor(() => expect(screen.queryByText('Amina Bekele')).toBeNull());
    expect(screen.getByText('Samuel Tesfaye')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search leave requests'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Leave type'), { target: { value: 'sick_card' } });
    await waitFor(() => expect(screen.queryByText('Amina Bekele')).toBeNull());
    expect(screen.getByText('Samuel Tesfaye')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Leave type'), { target: { value: 'all' } });
    const statusGroup = screen.getByRole('group', { name: 'Filter by status' });
    fireEvent.click(within(statusGroup).getByRole('button', { name: /^Approved/ }));
    await waitFor(() => expect(screen.queryByText('Amina Bekele')).toBeNull());
    expect(screen.getByText('Hanna Girma')).toBeTruthy();
  });

  it('sorts the queue by submission and leave start without inventing order', async () => {
    renderPage();
    await screen.findByText('Amina Bekele');

    const table = screen.getByRole('table');
    const rows = () => within(table).getAllByRole('row').slice(1);
    expect(within(rows()[0]).getByText('Samuel Tesfaye')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'start-desc' } });
    await waitFor(() => expect(within(rows()[0]).getByText('Amina Bekele')).toBeTruthy());

    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'submitted-asc' } });
    await waitFor(() => expect(within(rows()[0]).getByText('Amina Bekele')).toBeTruthy());
  });

  it('filters by the leave date range using real request dates', async () => {
    renderPage();
    await screen.findByText('Amina Bekele');

    const statusGroup = screen.getByRole('group', { name: 'Filter by status' });
    fireEvent.click(within(statusGroup).getByRole('button', { name: /^All/ }));
    await screen.findByText('Dawit Alemu');

    fireEvent.change(screen.getByLabelText('Leave dates from'), { target: { value: today } });
    fireEvent.change(screen.getByLabelText('Leave dates to'), { target: { value: today } });

    await waitFor(() => expect(screen.queryByText('Amina Bekele')).toBeNull());
    expect(screen.queryByText('Dawit Alemu')).toBeNull();
    expect(screen.getByText('Samuel Tesfaye')).toBeTruthy();
    expect(screen.getByText('Hanna Girma')).toBeTruthy();
  });

  it('opens the real request details drawer with reason and decision record', async () => {
    renderPage();
    await screen.findByText('Amina Bekele');

    const statusGroup = screen.getByRole('group', { name: 'Filter by status' });
    fireEvent.click(within(statusGroup).getByRole('button', { name: /^All/ }));
    await screen.findByText('Hanna Girma');

    fireEvent.click(screen.getByRole('button', { name: 'View details for Hanna Girma' }));

    const dialog = await screen.findByRole('dialog', { name: 'Leave request details' });
    expect(within(dialog).getByText('Hanna Girma')).toBeTruthy();
    expect(within(dialog).getByText('Personal matter.')).toBeTruthy();
    expect(within(dialog).getByText('Test Director')).toBeTruthy();
    expect(within(dialog).getByText('Approved.')).toBeTruthy();
    expect(within(dialog).getByText('This request is already closed.')).toBeTruthy();
  });

  it('requires confirmation, sends the existing decision request, and refreshes the queue', async () => {
    renderPage();
    await screen.findByText('Amina Bekele');

    const row = screen.getByText('Amina Bekele').closest('tr');
    fireEvent.click(within(row).getByRole('button', { name: 'Approve' }));

    const confirm = await screen.findByRole('dialog', { name: 'Confirm leave approval' });
    expect(within(confirm).getByText('Family medical appointment out of town.')).toBeTruthy();

    fireEvent.change(within(confirm).getByLabelText('Decision note (optional)'), {
      target: { value: 'Approved. Please arrange cover for your lessons.' }
    });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Confirm approval' }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/absence/r1/decision', {
      decision: 'approve',
      remarks: 'Approved. Please arrange cover for your lessons.'
    }));
    expect(await screen.findByText('Leave request approved.')).toBeTruthy();
    expect(api.get.mock.calls.filter(([url]) => url === '/absence/all').length).toBeGreaterThan(1);
    await waitFor(() => expect(screen.queryByText('Amina Bekele')).toBeNull());
    expect(within(screen.getByRole('button', { name: /^Pending approvals/ })).getByText('1')).toBeTruthy();
  });

  it('shows approved and pending leave distinctly in the calendar', async () => {
    renderPage();
    await screen.findByText('Amina Bekele');

    fireEvent.click(screen.getByRole('button', { name: /View Leave Calendar/ }));

    expect(await screen.findByRole('grid', { name: /staff leave/ })).toBeTruthy();
    expect(screen.getByText('Approved leave')).toBeTruthy();
    expect(screen.getByText('Pending — not confirmed')).toBeTruthy();
    expect(screen.getByRole('complementary', { name: 'Leave in this month' })).toBeTruthy();
    expect(screen.getByText('Leave in this month')).toBeTruthy();
    expect(screen.getAllByText('Amina Bekele').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Hanna Girma').length).toBeGreaterThan(0);
  });

  it('navigates the leave calendar by month through the real overview endpoint', async () => {
    renderPage();
    await screen.findByText('Amina Bekele');

    fireEvent.click(screen.getByRole('button', { name: /View Leave Calendar/ }));
    await screen.findByRole('grid', { name: /staff leave/ });
    expect(screen.getByRole('heading', { name: monthLabel(month) })).toBeTruthy();

    const nextMonth = shiftMonth(month, 1);
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));

    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/absence/director-overview', {
      params: { month: nextMonth }
    }));
    expect(await screen.findByRole('heading', { name: monthLabel(nextMonth) })).toBeTruthy();
  });

  it('distinguishes an empty school from a caught-up approval queue', async () => {
    queueData = [];
    overviewData = buildOverview({ summary: { total: 0, pendingApprovals: 0 }, calendar: [] });
    renderPage();

    expect(await screen.findByText('No leave requests yet')).toBeTruthy();
    expect(screen.getByText(/Staff leave requests will appear here/)).toBeTruthy();

    cleanup();
    queueData = [approvedRequest];
    overviewData = buildOverview({ summary: { total: 1, pendingApprovals: 0 }, calendar: [approvedRequest] });
    renderPage();

    expect(await screen.findByText("You're all caught up")).toBeTruthy();
    expect(screen.getByText('There are no leave requests waiting for your decision.')).toBeTruthy();
  });

  it('shows a contextual error state and retries the queue', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/absence/all') return Promise.reject({ response: { data: { error: 'Queue is offline.' } } });
      if (url === '/absence/director-overview') return Promise.resolve({ data: buildOverview() });
      return Promise.resolve({ data: {} });
    });

    renderPage();

    expect(await screen.findByText('The approval queue could not be loaded')).toBeTruthy();
    expect(screen.getByText('Queue is offline.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(api.get.mock.calls.filter(([url]) => url === '/absence/all').length).toBeGreaterThan(1));
  });

  it('keeps the director personal request as a secondary action and submits it to the academic office', async () => {
    renderPage();
    await screen.findByText('Amina Bekele');

    fireEvent.click(screen.getByRole('button', { name: /Request my leave/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Request my own leave' });
    expect(within(dialog).getByText(/you cannot approve it yourself/i)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Send request' })).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Start date'), { target: { value: addDaysKey(today, 10) } });
    fireEvent.change(within(dialog).getByLabelText('End date'), { target: { value: addDaysKey(today, 11) } });
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Family commitment.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send request' }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/absence/staff-request', expect.any(FormData)));
    const form = api.post.mock.calls.find(([url]) => url === '/absence/staff-request')[1];
    expect(form.get('type')).toBe('leave');
    expect(form.get('fromDate')).toBe(addDaysKey(today, 10));
    expect(form.get('reason')).toBe('Family commitment.');
    expect(await within(dialog).findByText(/sent to the academic office/i)).toBeTruthy();
  });
});
