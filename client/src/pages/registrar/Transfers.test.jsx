// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, within, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Transfers from './Transfers';
import api from '../../api';
import { WorkspaceScopeProvider } from '../../context/WorkspaceScope';

const mockAuth = vi.hoisted(() => ({ role: 'admin', schoolId: 'school-1' }));

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
  assetUrl: (path) => path || ''
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    session: { role: mockAuth.role, school_id: mockAuth.schoolId, admin_id: 'actor-1' },
    loading: false
  })
}));

const pendingTransfer = {
  _id: 'trf1',
  reference: 'TRF-2026-00001',
  sourceSchoolId: 'school-1',
  destinationSchoolId: 'school-2',
  sourceSchoolName: 'Test High School',
  destinationSchoolName: 'Northgate Secondary',
  studentId: 'TC1001',
  studentName: 'Hana Bekele',
  grade: 11,
  section: 'A',
  stream: 'Natural Science',
  reason: 'Family relocation',
  reasonCode: 'family-relocation',
  notes: 'The family is moving before the next term.',
  effectiveDate: '2026-11-01',
  status: 'pending',
  entryPath: 'registrar',
  requestedBy: 'registrar-1',
  requestedByName: 'Registrar One',
  requestedByRole: 'registrar',
  createdAt: '2026-10-20T08:00:00.000Z',
  updatedAt: '2026-10-20T08:00:00.000Z',
  documentCount: 1,
  documents: [],
  infoRequests: [],
  events: []
};

const incomingTransfer = {
  ...pendingTransfer,
  _id: 'trf2',
  reference: 'TRF-2026-00002',
  sourceSchoolId: 'school-2',
  destinationSchoolId: 'school-1',
  sourceSchoolName: 'Northgate Secondary',
  destinationSchoolName: 'Test High School',
  studentId: 'TC2002',
  studentName: 'Samuel Tesfaye',
  requestedBy: 'registrar-2',
  requestedByName: 'Northgate Registrar',
  status: 'released',
  decidedAt: '2026-10-21T08:00:00.000Z',
  decidedByName: 'Northgate Director'
};

const overview = {
  total: 2,
  awaitingDirector: 1,
  awaitingReceiving: 1,
  completed: 0,
  actionRequired: 1,
  rejected: 0,
  declined: 0,
  cancelled: 0,
  approvedThisYear: 0,
  averageProcessingDays: null,
  averageSampleSize: 0,
  actionLabel: 'Needs your decision'
};

const listPayload = {
  transfers: [pendingTransfer, incomingTransfer],
  schools: [
    { _id: 'school-1', name: 'Test High School', code: 'THS' },
    { _id: 'school-2', name: 'Northgate Secondary', code: 'NG-01' }
  ],
  reasons: [
    { value: 'family-relocation', label: 'Family relocation' },
    { value: 'other', label: 'Other' }
  ],
  destinations: [
    { _id: 'school-2', name: 'Northgate Secondary', code: 'NG-01', region: 'Addis Ababa' }
  ],
  grades: [9, 10, 11],
  sections: ['A', 'B'],
  years: [2026],
  total: 2,
  page: 1,
  pages: 1,
  limit: 15
};

const pendingDetail = {
  transfer: { ...pendingTransfer, documents: [] },
  timeline: [
    {
      type: 'submitted', at: '2026-10-20T08:00:00.000Z', byName: 'Registrar One',
      byRole: 'registrar', schoolName: 'Test High School',
      fromStatus: '', toStatus: 'pending', note: 'Submitted for director review.'
    }
  ],
  permissions: {
    canRelease: true, canReject: true, canAccept: false, canDecline: false,
    canRequestInfo: false, canProvideInfo: false, canRetry: false, canCancel: true,
    canUploadDocuments: true, canDeleteDocuments: true
  },
  side: 'source',
  student: {
    studentId: 'TC1001', name: 'Hana Bekele', grade: 11, section: 'A',
    stream: 'Natural Science', status: 'active'
  },
  schools: {
    source: { _id: 'school-1', name: 'Test High School', code: 'THS', region: 'Addis Ababa' },
    destination: { _id: 'school-2', name: 'Northgate Secondary', code: 'NG-01', region: 'Addis Ababa' }
  }
};

const incomingDetail = {
  ...pendingDetail,
  transfer: { ...incomingTransfer, documents: [], infoRequests: [] },
  permissions: {
    canRelease: false, canReject: false, canAccept: true, canDecline: true,
    canRequestInfo: true, canProvideInfo: false, canRetry: false, canCancel: false,
    canUploadDocuments: true, canDeleteDocuments: false
  },
  side: 'destination',
  student: {
    studentId: 'TC2002', name: 'Samuel Tesfaye', grade: 10, section: 'B',
    stream: null, status: 'active'
  }
};

const report = {
  total: 2,
  accepted: 0,
  rejected: 0,
  pending: 1,
  byStatus: [{ value: 'pending', label: 'Awaiting Director Release', count: 1 }],
  byReason: [{ value: 'family-relocation', label: 'Family relocation', count: 1 }],
  byDestination: [{ id: 'school-2', name: 'Northgate Secondary', count: 1 }],
  byGrade: [{ grade: 11, count: 1 }],
  byYear: [{ year: 2026, count: 2 }],
  averageProcessingDays: null,
  averageSampleSize: 0,
  generatedAt: '2026-10-22T12:00:00.000Z'
};

function installNetwork(overrides = {}) {
  api.get.mockImplementation((url, config) => {
    const params = config?.params || {};
    if (url === '/transfer/overview') return Promise.resolve({ data: overrides.overview || overview });
    if (url === '/transfer/all') {
      if (params.search === 'zzz') {
        return Promise.resolve({ data: { ...listPayload, transfers: [], total: 0, pages: 1 } });
      }
      if (params.page === 2) {
        return Promise.resolve({
          data: { ...listPayload, total: 60, pages: 3, page: 2, transfers: [incomingTransfer] }
        });
      }
      return Promise.resolve({
        data: { ...listPayload, total: overrides.total || 2, pages: overrides.pages || 1 }
      });
    }
    if (url === '/transfer/students') {
      const all = overrides.students || [{
        _id: 's1', studentId: 'TC1001', name: 'Hana Bekele', firstName: 'Hana',
        lastName: 'Bekele', grade: 11, section: 'A', stream: 'Natural Science',
        status: 'active', eligibility: { eligible: true, reason: '', code: '' }
      }];
      const query = String(params.search || '').toLowerCase();
      const students = query
        ? all.filter((student) => `${student.name} ${student.studentId}`.toLowerCase().includes(query))
        : all;
      return Promise.resolve({ data: { students } });
    }
    if (url === '/transfer/report') return Promise.resolve({ data: report });
    if (url.startsWith('/transfer/')) {
      return Promise.resolve({ data: overrides.detail || pendingDetail });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
  api.post.mockResolvedValue({ data: { transfer: { ...pendingTransfer, status: 'released' } } });
}

function renderPage(path = '/registrar/transfers') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Transfers />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuth.role = 'admin';
  mockAuth.schoolId = 'school-1';
  installNetwork();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Student transfer centre', () => {
  it('renders real overview cards, the workflow and the register', async () => {
    renderPage();

    expect(await screen.findAllByText('Hana Bekele')).toBeTruthy();
    expect(screen.getAllByText('TRF-2026-00001').length).toBeGreaterThan(0);
    expect(screen.getAllByText('TRF-2026-00002').length).toBeGreaterThan(0);
    expect(screen.getByText('How a transfer moves')).toBeTruthy();
    expect(screen.getAllByText('Awaiting Director Release').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Awaiting Receiving School').length).toBeGreaterThan(0);

    const directorCard = screen.getByRole('button', { name: /awaiting director release/i });
    expect(within(directorCard).getByText('1')).toBeTruthy();
    const completedCard = screen.getByRole('button', { name: /completed transfers/i });
    expect(within(completedCard).getByText('0')).toBeTruthy();
    expect(screen.getByText('Not yet available')).toBeTruthy();

    expect(api.get).toHaveBeenCalledWith('/transfer/overview');
    expect(api.get).toHaveBeenCalledWith('/transfer/all', {
      params: expect.objectContaining({ meta: 1, page: 1, limit: 15 })
    });
  });

  it('filters, debounces search, resets the page and pages through real records', async () => {
    installNetwork({ total: 60, pages: 3 });
    renderPage();
    await screen.findAllByText('Hana Bekele');

    fireEvent.click(screen.getByRole('button', { name: /^filters/i }));
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'pending' } });
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/transfer/all', {
        params: expect.objectContaining({ status: 'pending', page: 1 })
      });
    });

    fireEvent.change(screen.getByRole('searchbox', { name: /search transfers/i }), {
      target: { value: 'Hana' }
    });
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/transfer/all', {
        params: expect.objectContaining({ search: 'Hana', page: 1 })
      });
    }, { timeout: 1500 });

    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/transfer/all', {
        params: expect.objectContaining({ page: 2 })
      });
    });
    expect(await screen.findByText('Page 2 of 3')).toBeTruthy();
  });

  it('opens the detail drawer and releases a request through the confirmation dialog', async () => {
    renderPage();
    await screen.findAllByText('TRF-2026-00001');

    fireEvent.click(screen.getAllByRole('button', { name: 'TRF-2026-00001' })[0]);
    const drawer = await screen.findByRole('dialog', { name: /transfer details/i });
    expect(within(drawer).getByText('Hana Bekele')).toBeTruthy();
    expect(within(drawer).getByText('The family is moving before the next term.')).toBeTruthy();
    expect(within(drawer).getByText('Submitted for director review.')).toBeTruthy();
    expect(within(drawer).getByText('Family relocation')).toBeTruthy();

    fireEvent.click(within(drawer).getByRole('button', { name: /release student/i }));
    const confirm = await screen.findByRole('dialog', { name: /release student for transfer/i });
    expect(within(confirm).getByText(/the transfer is not complete yet/i)).toBeTruthy();
    fireEvent.click(within(confirm).getByRole('button', { name: /^release student$/i }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/transfer/trf1/decision', {
        decision: 'approved', notes: ''
      });
    });
    expect(await screen.findByText(/Student released\. The receiving school must still accept/i)).toBeTruthy();
  });

  it('lets the receiving registrar accept a released transfer', async () => {
    mockAuth.role = 'registrar';
    installNetwork({ detail: incomingDetail });
    renderPage();

    await screen.findAllByText('Samuel Tesfaye');
    fireEvent.click(screen.getAllByRole('button', { name: 'TRF-2026-00002' })[0]);
    const drawer = await screen.findByRole('dialog', { name: /transfer details/i });
    expect(within(drawer).getByText(/accept transfer/i)).toBeTruthy();

    fireEvent.click(within(drawer).getByRole('button', { name: /accept transfer/i }));
    const confirm = await screen.findByRole('dialog', { name: /accept this transfer/i });
    expect(within(confirm).getByText(/creates the receiving enrollment immediately/i)).toBeTruthy();
    fireEvent.click(within(confirm).getByRole('button', { name: /^accept transfer$/i }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/transfer/trf2/accept', {
        decision: 'accepted', notes: ''
      });
    });
  });

  it('submits a request with a stable idempotency key and no fake effect', async () => {
    mockAuth.role = 'registrar';
    api.post.mockResolvedValue({
      data: { transfer: { ...pendingTransfer, _id: 'trf9', reference: 'TRF-2026-00009' } }
    });
    renderPage();
    await screen.findAllByText('Hana Bekele');

    const newButtons = screen.getAllByRole('button', { name: /new transfer/i });
    fireEvent.click(newButtons[0]);
    const wizard = await screen.findByRole('dialog', { name: /create a student transfer/i });
    expect(within(wizard).getByText('Select students')).toBeTruthy();

    fireEvent.click(await within(wizard).findByRole('option', { name: /Hana Bekele/i }));
    fireEvent.click(within(wizard).getByRole('button', { name: /continue/i }));
    expect(within(wizard).getByText('Destination school')).toBeTruthy();

    fireEvent.click(within(wizard).getByRole('option', { name: /Northgate Secondary/i }));
    fireEvent.click(within(wizard).getByRole('button', { name: /continue/i }));
    expect(within(wizard).getByText('Transfer details')).toBeTruthy();

    fireEvent.change(within(wizard).getByLabelText(/transfer reason/i), {
      target: { value: 'family-relocation' }
    });
    fireEvent.change(within(wizard).getByLabelText(/administrative notes/i), {
      target: { value: 'Guardian requested the move.' }
    });
    fireEvent.click(within(wizard).getByRole('button', { name: /continue/i }));
    expect(within(wizard).getByText('Review and submit')).toBeTruthy();
    expect(within(wizard).getByText(/does not release the student/i)).toBeTruthy();

    fireEvent.click(within(wizard).getByRole('button', { name: /submit for director review/i }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/transfer', expect.objectContaining({
        studentId: 'TC1001',
        destinationSchoolId: 'school-2',
        reasonCode: 'family-relocation',
        notes: 'Guardian requested the move.',
        clientRequestId: expect.any(String)
      }));
    });
    const body = api.post.mock.calls.find(([url]) => url === '/transfer')[1];
    expect(body.clientRequestId.length).toBeGreaterThan(8);
  });

  it('submits several selected students as one bulk batch and reports skips honestly', async () => {
    mockAuth.role = 'registrar';
    installNetwork({
      students: [
        {
          _id: 's1', studentId: 'TC1001', name: 'Hana Bekele', firstName: 'Hana',
          lastName: 'Bekele', grade: 11, section: 'A', stream: 'Natural Science',
          status: 'active', eligibility: { eligible: true, reason: '', code: '' }
        },
        {
          _id: 's2', studentId: 'TC1006', name: 'Dawit Mekonnen', firstName: 'Dawit',
          lastName: 'Mekonnen', grade: 10, section: 'A', stream: null,
          status: 'active', eligibility: { eligible: true, reason: '', code: '' }
        },
        {
          _id: 's3', studentId: 'TC1007', name: 'Sami Suspended', firstName: 'Sami',
          lastName: 'Suspended', grade: 9, section: 'B', stream: null,
          status: 'active', eligibility: { eligible: false, reason: 'This student is suspended.', code: 'suspended' }
        }
      ]
    });
    api.post.mockImplementation((url) => {
      if (url === '/transfer/bulk') {
        return Promise.resolve({
          data: {
            created: [{
              ...pendingTransfer, _id: 'trf-b1', reference: 'TRF-2026-00011',
              studentId: 'TC1001', studentName: 'Hana Bekele'
            }],
            duplicates: [],
            skipped: [{
              studentId: 'TC1006', name: 'Dawit Mekonnen', code: 'existing_transfer',
              reason: 'An active transfer already exists for this student.'
            }],
            totalRequested: 2, createdCount: 1, duplicateCount: 0, skippedCount: 1
          }
        });
      }
      return Promise.resolve({ data: {} });
    });
    renderPage();
    await screen.findAllByText('Hana Bekele');

    fireEvent.click(screen.getAllByRole('button', { name: /new transfer/i })[0]);
    const wizard = await screen.findByRole('dialog', { name: /create a student transfer/i });
    await within(wizard).findByRole('option', { name: /Hana Bekele/i });

    // Blocked students stay visible with a reason and cannot be selected.
    fireEvent.click(within(wizard).getByRole('option', { name: /Sami Suspended/i }));
    expect(within(wizard).queryByText(/Selected students/)).toBeNull();
    expect(within(wizard).getByText('This student is suspended.')).toBeTruthy();

    fireEvent.click(within(wizard).getByRole('option', { name: /Hana Bekele/i }));
    expect(within(wizard).getByText('1 selected')).toBeTruthy();

    // Search swaps the visible list while preserving the earlier selection.
    fireEvent.change(within(wizard).getByRole('searchbox', { name: /search students/i }), {
      target: { value: 'Dawit' }
    });
    await within(wizard).findByRole('option', { name: /Dawit Mekonnen/i }, { timeout: 2000 });
    await waitFor(() => {
      expect(within(wizard).queryByRole('option', { name: /Hana Bekele/i })).toBeNull();
    });
    expect(within(wizard).getByText('Selected students (1)')).toBeTruthy();
    fireEvent.click(within(wizard).getByRole('option', { name: /Dawit Mekonnen/i }));

    fireEvent.click(within(wizard).getByRole('button', { name: /clear student search/i }));
    await within(wizard).findByRole('option', { name: /Hana Bekele/i });
    expect(within(wizard).getByText('Selected students (2)')).toBeTruthy();

    fireEvent.click(within(wizard).getByRole('button', { name: /continue/i }));
    expect(within(wizard).getByText('Destination school')).toBeTruthy();
    expect(within(wizard).getByText(/all 2 selected students/i)).toBeTruthy();
    fireEvent.click(within(wizard).getByRole('option', { name: /Northgate Secondary/i }));
    fireEvent.click(within(wizard).getByRole('button', { name: /continue/i }));
    expect(within(wizard).getByText('Transfer details')).toBeTruthy();
    fireEvent.change(within(wizard).getByLabelText(/transfer reason/i), {
      target: { value: 'family-relocation' }
    });
    fireEvent.click(within(wizard).getByRole('button', { name: /continue/i }));
    expect(within(wizard).getByText('2 students selected')).toBeTruthy();
    expect(within(wizard).getByRole('button', { name: /submit 2 students for director review/i })).toBeTruthy();
    fireEvent.click(within(wizard).getByRole('button', { name: /submit 2 students for director review/i }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/transfer/bulk', expect.objectContaining({
        studentIds: ['TC1001', 'TC1006'],
        destinationSchoolId: 'school-2',
        reasonCode: 'family-relocation',
        clientRequestId: expect.any(String)
      }));
    });
    expect(api.post.mock.calls.some(([url]) => url === '/transfer')).toBe(false);

    expect(await within(wizard).findByText('Transfer requests submitted')).toBeTruthy();
    expect(within(wizard).getByText('Created (1)')).toBeTruthy();
    expect(within(wizard).getByText('Skipped (1)')).toBeTruthy();
    expect(within(wizard).getByText(/An active transfer already exists for this student\./i)).toBeTruthy();
    expect(within(wizard).getByRole('button', { name: 'Done' })).toBeTruthy();
    await waitFor(() => {
      expect(api.get.mock.calls.some(([url]) => url === '/transfer/all')).toBe(true);
    });
  });

  it('shows a filter-aware empty state instead of claiming no transfers exist', async () => {
    renderPage();
    await screen.findAllByText('Hana Bekele');

    fireEvent.change(screen.getByRole('searchbox', { name: /search transfers/i }), {
      target: { value: 'zzz' }
    });
    expect(await screen.findByText('No transfers match your filters.', {}, { timeout: 1500 })).toBeTruthy();
    expect(screen.queryByText('No transfer requests yet')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /clear filters/i }));
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/transfer/all', {
        params: expect.not.objectContaining({ search: 'zzz' })
      });
    });
  });

  it('renders an honest report with a nullable average', async () => {
    renderPage();
    await screen.findAllByText('Hana Bekele');

    fireEvent.click(screen.getByRole('button', { name: /^reports$/i }));
    const reportDialog = await screen.findByRole('dialog', { name: /transfer report/i });
    expect(within(reportDialog).getByText('Awaiting Director Release')).toBeTruthy();
    expect(within(reportDialog).getByText('Northgate Secondary')).toBeTruthy();
    expect(within(reportDialog).getByText('Not yet available')).toBeTruthy();
    expect(within(reportDialog).getByText(/No completed transfers in this range/i)).toBeTruthy();
    expect(within(reportDialog).getByText(/Every number is calculated from stored transfer records/i)).toBeTruthy();
  });

  it('shows a retryable error instead of a misleading empty register', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/transfer/overview') return Promise.resolve({ data: overview });
      return Promise.reject({ response: { data: { error: 'The transfer service is offline.' } } });
    });
    renderPage();

    expect(await screen.findByText('The transfer register could not be loaded')).toBeTruthy();
    expect(screen.getByText('The transfer service is offline.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy();
    expect(screen.queryByText('No transfer requests yet')).toBeNull();
  });

  it('does not fabricate zero overview metrics when the summary fails', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/transfer/overview') {
        return Promise.reject({ response: { data: { error: 'The transfer summary is offline.' } } });
      }
      if (url === '/transfer/all') return Promise.resolve({ data: listPayload });
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
    renderPage();

    expect(await screen.findByText('The transfer summary is offline.')).toBeTruthy();
    const totalCard = screen.getByRole('button', { name: /total transfers/i });
    expect(totalCard.disabled).toBe(true);
    expect(within(totalCard).getByText('—')).toBeTruthy();
    expect(within(totalCard).queryByText('0')).toBeNull();
  });

  it('lets a director inspect the registrar workspace without write actions', async () => {
    mockAuth.role = 'admin';
    render(
      <MemoryRouter initialEntries={['/registrar/transfers']}>
        <WorkspaceScopeProvider value="registrar">
          <Transfers />
        </WorkspaceScopeProvider>
      </MemoryRouter>
    );

    expect(await screen.findAllByText('Hana Bekele')).toBeTruthy();
    expect(screen.getByText(/transfer actions are read-only here/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /new transfer/i })).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: 'TRF-2026-00001' })[0]);
    const drawer = await screen.findByRole('dialog', { name: /transfer details/i });
    expect(within(drawer).queryByRole('button', { name: /release student/i })).toBeNull();
    expect(within(drawer).getByText(/read-only oversight view/i)).toBeTruthy();
  });
});
