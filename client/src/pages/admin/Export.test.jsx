// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, within, fireEvent, cleanup } from '@testing-library/react';
import Export from './Export';
import api from '../../api';

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn() }
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ session: { role: 'admin', school_id: 'school-1' }, loading: false })
}));

const catalog = {
  categories: [
    {
      key: 'students',
      label: 'Students & admissions',
      description: 'Rosters, contacts and admissions.',
      icon: 'users',
      datasets: ['students']
    }
  ],
  datasets: [
    {
      key: 'students',
      label: 'Student records',
      description: 'The school roster.',
      category: 'students',
      icon: 'users',
      supports: ['academicYear', 'grades', 'sections', 'statuses', 'search'],
      formats: ['csv', 'xlsx', 'json'],
      importCompatible: true,
      importNote: 'CSV files from this dataset import through the Students page.',
      statusOptions: [{ value: 'active', label: 'Active' }],
      fields: [
        { key: 'studentId', label: 'Student ID', group: 'identity', groupLabel: 'Identity', default: true, requiredImport: true, importCritical: true, sensitive: false },
        { key: 'firstName', label: 'First', group: 'identity', groupLabel: 'Identity', default: true, requiredImport: true, importCritical: true, sensitive: false },
        { key: 'section', label: 'Section', group: 'school', groupLabel: 'School', default: true, importCritical: true, sensitive: false },
        { key: 'phone', label: 'Phone', group: 'contact', groupLabel: 'Contact', default: false, sensitive: true }
      ]
    }
  ],
  formats: [
    { key: 'csv', label: 'CSV', description: 'Spreadsheet and import format.' },
    { key: 'xlsx', label: 'Excel', description: 'Excel workbook.' },
    { key: 'json', label: 'JSON', description: 'Structured data.' }
  ],
  groups: {},
  quickExports: [
    { key: 'students', label: 'Export Students CSV', dataset: 'students', format: 'csv', url: '/admin/export/students' }
  ],
  options: {
    academicYears: [{ value: '2026-2027', label: '2026-2027', isCurrent: true }],
    currentAcademicYear: '2026-2027',
    grades: [9, 10],
    sections: ['A', 'B'],
    classes: [{ grade: 9, section: 'A', name: '9A' }],
    subjects: [],
    exams: [],
    staff: [],
    semesters: [{ value: 1, label: 'Semester 1' }, { value: 2, label: 'Semester 2' }],
    activityCategories: []
  }
};

const previewBody = {
  count: 2,
  dataset: 'students',
  format: 'csv',
  fields: [
    { key: 'studentId', label: 'Student ID' },
    { key: 'firstName', label: 'First' }
  ],
  sample: [['S-1', 'Amina'], ['S-2', 'Bekele']],
  importCompatibility: { compatible: true, message: 'Imports back.' },
  filters: { academicYear: '2026-2027', grades: [], sections: [], search: '' }
};

function mockNetwork() {
  api.get.mockImplementation((url) => {
    if (url === '/admin/export/catalog') return Promise.resolve({ data: catalog });
    if (url === '/admin/export/history') {
      return Promise.resolve({ data: { entries: [], total: 0, page: 1, limit: 10, pages: 1 } });
    }
    if (url === '/admin/export/students') {
      return Promise.resolve({
        data: new Blob(['Student ID,First\r\nS-1,Amina']),
        headers: { 'content-disposition': 'attachment; filename="students_all-years.csv"' }
      });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });

  api.post.mockImplementation((url) => {
    if (url === '/admin/export/preview') return Promise.resolve({ data: previewBody });
    if (url === '/admin/export/generate') {
      return Promise.resolve({
        data: new Blob(['Student ID,First\r\nS-1,Amina']),
        headers: { 'content-disposition': 'attachment; filename="students_2026-2027.csv"' }
      });
    }
    return Promise.reject(new Error(`unexpected POST ${url}`));
  });
}

async function openWizard() {
  fireEvent.click(screen.getByRole('button', { name: /create export/i }));
  const dialog = await screen.findByRole('dialog', { name: /create a school data export/i });
  fireEvent.click(within(dialog).getByRole('button', { name: /student records/i }));
  await within(dialog).findByText(/scope this export/i);
  return dialog;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockNetwork();
  Object.defineProperty(window.URL, 'createObjectURL', { configurable: true, writable: true, value: vi.fn(() => 'blob:test') });
  Object.defineProperty(window.URL, 'revokeObjectURL', { configurable: true, writable: true, value: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('School Data Export Center page', () => {
  it('renders the real catalogue and downloads the legacy quick export', async () => {
    render(<Export />);

    await screen.findByText('School Data Export Center');
    expect(screen.getByText('Student records')).toBeTruthy();
    expect(screen.getByText('Export Students CSV')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /download csv/i }));

    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/admin/export/students', { responseType: 'blob' });
    });
    await waitFor(() => expect(window.URL.createObjectURL).toHaveBeenCalled());
    expect(await screen.findByText(/Export Students CSV downloaded/i)).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/admin/export/history', { params: { page: 1, limit: 10 } });
  });

  it('drives scope, columns, real preview and a real file download', async () => {
    render(<Export />);
    await screen.findByText('School Data Export Center');

    const dialog = await openWizard();

    // Scope step: the academic year is genuinely offered and defaults to all.
    const year = within(dialog).getByLabelText('Academic year');
    expect(year.value).toBe('all');
    fireEvent.change(year, { target: { value: '2026-2027' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /continue/i }));

    // Columns step: required import columns are already checked and locked.
    const required = within(dialog).getByRole('checkbox', { name: /student id/i });
    expect(required.checked).toBe(true);
    expect(required.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: /continue/i }));

    // Review step asks the server for an exact count and a real sample.
    await within(dialog).findByRole('status', { name: /2 records will be exported/i });
    expect(within(dialog).getByText('Amina')).toBeTruthy();
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/admin/export/preview', expect.objectContaining({
        dataset: 'students',
        format: 'csv',
        filters: expect.objectContaining({ academicYear: '2026-2027' })
      }));
    });

    fireEvent.click(within(dialog).getByRole('button', { name: /generate & download/i }));

    await within(dialog).findByText(/students_2026-2027.csv/i);
    expect(window.URL.createObjectURL).toHaveBeenCalled();
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
    expect(api.post).toHaveBeenCalledWith(
      '/admin/export/generate',
      expect.objectContaining({ dataset: 'students', format: 'csv' }),
      { responseType: 'blob' }
    );
  });

  it('refuses to generate when no records match and offers to adjust filters', async () => {
    api.post.mockImplementation((url) => {
      if (url === '/admin/export/preview') {
        return Promise.resolve({
          data: { ...previewBody, count: 0, sample: [] }
        });
      }
      return Promise.reject(new Error('generate must not be called'));
    });

    render(<Export />);
    await screen.findByText('School Data Export Center');
    const dialog = await openWizard();
    fireEvent.click(within(dialog).getByRole('button', { name: /continue/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /continue/i }));

    await within(dialog).findByText(/no records match these filters/i);
    expect(within(dialog).getByRole('button', { name: /generate & download/i }).disabled).toBe(true);
    expect(within(dialog).getByRole('button', { name: /adjust filters/i })).toBeTruthy();
  });
});
