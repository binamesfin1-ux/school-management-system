// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, within, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminStudents from './Students';
import api from '../../api';

const mockAuth = vi.hoisted(() => ({ role: 'admin' }));

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
  assetUrl: (path) => path || ''
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ session: { role: mockAuth.role, school_id: 'school-1' }, loading: false })
}));

const overview = {
  total: 2,
  active: 1,
  suspended: 1,
  attention: 1,
  statusCounts: { active: 1, suspended: 1 },
  riskCounts: { Safe: 1, Watch: 1 },
  gradeCounts: { 11: 1, 10: 1 },
  average: 79.67,
  averageCount: 1,
  academicsAvailable: true
};

const roster = {
  students: [
    {
      _id: 's1', studentId: 'STU1001', firstName: 'Merriam', lastName: 'Ejigu',
      grade: 11, section: 'A', stream: 'Natural Science', status: 'active',
      riskLevel: 'Safe', academicYear: '2026', admissionDate: '2024-09-10'
    },
    {
      _id: 's2', studentId: 'STU1002', firstName: 'Abebe', lastName: 'Kebede',
      grade: 10, section: 'B', stream: null, status: 'suspended', isSuspended: true,
      riskLevel: 'Watch', academicYear: '2026'
    }
  ],
  metrics: {
    '11|A': [{ studentId: 'STU1001', avg: 79.67, rank: 1 }],
    '10|B': [{ studentId: 'STU1002', avg: null, rank: null }]
  },
  sections: ['A', 'B'],
  streams: ['Natural Science'],
  grades: [10, 11],
  years: ['2026'],
  total: 2,
  page: 1,
  limit: 25,
  pages: 1
};

function mockNetwork(overrides = {}) {
  api.get.mockImplementation((url, config) => {
    if (url === '/admin/students/overview') return Promise.resolve({ data: overrides.overview || overview });
    if (url === '/admin/students') {
      const page = config?.params?.page || 1;
      if (overrides.forParams) {
        const custom = overrides.forParams(config?.params || {});
        if (custom) return Promise.resolve({ data: custom });
      }
      if (overrides.roster) return Promise.resolve({ data: overrides.roster });
      return Promise.resolve({ data: { ...roster, page } });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/admin/students']}>
      <AdminStudents />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuth.role = 'admin';
  mockNetwork();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Director student directory', () => {
  it('renders real overview figures and student records without inventing marks', async () => {
    renderPage();

    expect(await screen.findByText('Merriam Ejigu')).toBeTruthy();
    expect(screen.getByText('Abebe Kebede')).toBeTruthy();
    // The average appears once in the overview and once in the row.
    expect(screen.getAllByText('79.67').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('#1')).toBeTruthy();
    // The second student has no average; the UI must not turn that into 0.
    expect(screen.getByText('No marks yet')).toBeTruthy();
    expect(document.querySelector('.sp-range').textContent).toContain('Showing 1–2 of 2 students');
    expect(screen.getByText(/Mean of 1 students with complete marks/)).toBeTruthy();

    const attention = screen.getByRole('button', { name: /show students requiring attention/i });
    expect(within(attention).getByText('1')).toBeTruthy();

    expect(api.get).toHaveBeenCalledWith('/admin/students/overview');
    expect(api.get).toHaveBeenCalledWith('/admin/students', {
      params: expect.objectContaining({ page: 1, limit: 25, sort: 'grade', dir: 'asc', metrics: 1 })
    });
  });

  it('combines filters, debounces search and resets to the first page', async () => {
    renderPage();
    await screen.findByText('Merriam Ejigu');

    fireEvent.change(screen.getByLabelText('Filter by grade'), { target: { value: '11' } });
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/admin/students', {
        params: expect.objectContaining({ grade: '11', page: 1 })
      });
    });

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'merriam' } });
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/admin/students', {
        params: expect.objectContaining({ search: 'merriam', page: 1 })
      });
    }, { timeout: 1500 });

    expect(screen.getByText('Search: “merriam”')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /remove filter grade 11/i }));
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/admin/students', {
        params: expect.not.objectContaining({ grade: '11' })
      });
    });
  });

  it('sorts by a real column and pages through the matching records', async () => {
    const pagedRoster = { ...roster, total: 60, pages: 3 };
    mockNetwork({
      roster: pagedRoster,
      forParams: (params) => (params.page === 2 ? { ...pagedRoster, page: 2 } : null)
    });

    renderPage();
    await screen.findByText('Merriam Ejigu');

    fireEvent.click(screen.getByRole('button', { name: /sort by academic performance/i }));
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/admin/students', {
        params: expect.objectContaining({ sort: 'average', dir: 'desc', page: 1 })
      });
    });

    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/admin/students', {
        params: expect.objectContaining({ page: 2 })
      });
    });
    expect(await screen.findByText('Page 2 of 3')).toBeTruthy();
  });

  it('opens the portal action menu, supports Escape, and keeps it out of the table DOM', async () => {
    renderPage();
    await screen.findByText('Merriam Ejigu');

    fireEvent.click(screen.getByRole('button', { name: /actions for merriam ejigu/i }));
    const menu = await screen.findByRole('menu', { name: /actions for merriam ejigu/i });
    expect(menu.parentElement).toBe(document.body);
    expect(within(menu).getByRole('menuitem', { name: /quick view/i })).toBeTruthy();

    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/quick view/i));
    fireEvent.keyDown(document.activeElement, { key: 'ArrowDown', bubbles: true });
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/academic record/i));
    fireEvent.keyDown(document.activeElement, { key: 'End', bubbles: true });
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/suspend/i));

    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('does not present a registrar restriction as missing academic data', async () => {
    mockAuth.role = 'registrar';
    mockNetwork({
      overview: {
        ...overview,
        average: null,
        averageCount: 0,
        academicsAvailable: false
      },
      roster: { ...roster, metrics: {} }
    });

    renderPage();
    await screen.findByText('Merriam Ejigu');

    expect(screen.getByText('Not available')).toBeTruthy();
    expect(screen.getByText('Academic results are not part of this workspace')).toBeTruthy();
    expect(screen.queryByText('No marks yet')).toBeNull();

    const listCall = api.get.mock.calls.find(([url]) => url === '/admin/students');
    expect(listCall[1].params.metrics).toBeUndefined();
  });

  it('shows a retryable error instead of a misleading empty roster', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/admin/students/overview') return Promise.resolve({ data: overview });
      return Promise.reject({ response: { data: { error: 'The roster service is offline.' } } });
    });

    renderPage();

    expect(await screen.findByText('The student directory could not load')).toBeTruthy();
    expect(screen.getByText('The roster service is offline.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy();
    expect(screen.queryByText('No students enrolled yet')).toBeNull();
  });

  it('shows an honest empty state and clears the filters', async () => {
    mockNetwork({
      forParams: (params) => (params.search === 'zzz'
        ? { ...roster, students: [], metrics: {}, total: 0, pages: 1 }
        : null)
    });

    renderPage();
    await screen.findByText('Merriam Ejigu');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(await screen.findByText('No students match “zzz”', {}, { timeout: 1500 })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /clear filters/i }));
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/admin/students', {
        params: expect.not.objectContaining({ search: 'zzz' })
      });
    });
  });

  it('opens a quick-view drawer with placement and no sensitive fields', async () => {
    renderPage();
    await screen.findByText('Merriam Ejigu');

    fireEvent.click(screen.getByRole('button', { name: /open quick view for merriam ejigu/i }));
    const dialog = await screen.findByRole('dialog', { name: /student profile/i });
    expect(within(dialog).getAllByText('STU1001').length).toBeGreaterThan(0);
    expect(within(dialog).getByText('Natural Science')).toBeTruthy();
    expect(within(dialog).getByText('Within Grade 11 · Section A')).toBeTruthy();
    expect(within(dialog).queryByText(/password/i)).toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /student profile/i })).toBeNull());
  });
});
