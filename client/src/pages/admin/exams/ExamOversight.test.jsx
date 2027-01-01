// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ExamOversight from './ExamOversight';
import api from '../../../api';

const roleState = vi.hoisted(() => ({
  value: { base: '/academics', isDirector: false, isAcademic: true }
}));

vi.mock('../../../api', () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn() },
  WS_URL: 'ws://localhost/ws',
  assetUrl: (value) => value
}));

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({
    session: {
      role: 'academics',
      admin_id: 'academic-1',
      school_id: 'school-1',
      academicYear: '2026/2027'
    }
  })
}));

vi.mock('../../../utils/portal', () => ({
  useRoleFlags: () => roleState.value
}));

const examRow = {
  _id: 'exam-1',
  title: 'Physics Midterm',
  gradeLevel: 11,
  maxMarks: 10,
  status: 'active',
  academicYear: '2026/2027',
  createdBy: 'teacher-1',
  createdByUser: { _id: 'teacher-1', name: 'Aisha Bekele' },
  subject: { _id: 'sub-1', name: 'Physics', stream: 'Natural Science', gradeLevel: 11 },
  questionCount: 5,
  sessionCount: 3,
  submittedCount: 2,
  resultsReleasedAt: null,
  scheduledStart: '2026-12-24T09:00:00.000Z'
};

const oldExamRow = {
  ...examRow,
  _id: 'exam-old',
  title: 'Last Year Physics',
  academicYear: '2025/2026',
  status: 'closed',
  createdBy: 'old-teacher',
  createdByUser: { _id: 'old-teacher', name: 'Old Teacher' },
  subject: { ...examRow.subject, name: 'Old Physics' }
};

beforeEach(() => {
  vi.clearAllMocks();
  roleState.value = { base: '/academics', isDirector: false, isAcademic: true };
  api.get.mockImplementation((url) => {
    if (url === '/exam-oversight/overview') {
      return Promise.resolve({
        data: {
          stats: { totalExams: 1, activeNow: 1, upcoming: 0, awaitingResults: 0, resultsReleased: 0 },
          issues: []
        }
      });
    }
    if (url === '/exam-oversight/options') {
      return Promise.resolve({
        data: {
          subjects: [{ _id: 'sub-1', name: 'Physics', gradeLevel: 11, stream: 'Natural Science' }],
          creators: [{ _id: 'teacher-1', firstName: 'Aisha', lastName: 'Bekele', role: 'homeroom_teacher' }],
          academicYears: [{ name: '2026/2027', isCurrent: true }]
        }
      });
    }
    if (url === '/exam-oversight/exams') {
      return Promise.resolve({ data: { exams: [examRow, oldExamRow], total: 2, page: 1, limit: 50 } });
    }
    if (url === '/admin/exams/exam-1/results') {
      return Promise.resolve({
        data: {
          exam: examRow,
          passMark: 80,
          passMarkRaw: 8,
          maxMarks: 10,
          questionCount: 10,
          results: [
            {
              session: { _id: 'sess-1', score: 80, status: 'submitted' },
              student: { studentId: 'STU1001', firstName: 'Sara', lastName: 'Kebede', grade: 11, section: 'A' },
              name: 'Sara Kebede',
              correctCount: 8,
              questionCount: 10
            },
            {
              sessionId: 'sess-3',
              studentId: 'STU1003',
              studentName: 'Hana Tesfaye',
              grade: 11,
              section: 'A',
              status: 'submitted',
              score: 55,
              correctCount: 5,
              questionCount: 10
            },
            {
              sessionId: 'sess-2',
              studentId: 'STU1002',
              studentName: 'Dawit Alemu',
              grade: 11,
              section: 'B',
              status: 'submitted',
              score: 60,
              correctCount: 6,
              questionCount: 10
            }
          ]
        }
      });
    }
    if (url === '/exam-oversight/results') {
      return Promise.resolve({
        data: {
          results: [{
            exam: {
              _id: 'exam-1',
              title: 'Physics Midterm',
              gradeLevel: 11,
              status: 'closed',
              academicYear: '2026/2027',
              createdBy: 'teacher-1',
              resultsReleasedAt: null
            },
            publicationStatus: 'awaiting',
            resultsReleasedAt: null
          }]
        }
      });
    }
    if (url === '/exam-oversight/calendar') {
      return Promise.resolve({
        data: {
          events: [{
            exam: { ...examRow, status: 'pending', scheduledStart: '2026-12-24T09:00:00.000Z' },
            subject: { _id: 'sub-1', name: 'Physics' },
            conflict: false
          }],
          conflicts: []
        }
      });
    }
    if (url === '/exam-oversight/insights') {
      const physics = {
        examId: 'exam-1',
        title: 'Physics Midterm',
        gradeLevel: 11,
        subject: 'Physics',
        questionCount: 5,
        submittedCount: 2,
        passedCount: 2,
        failedCount: 0,
        averageScore: 73.5,
        passMark: 50,
        passRate: 100
      };
      const chemistry = {
        examId: 'exam-2',
        title: 'Chemistry Quiz',
        gradeLevel: 11,
        subject: 'Chemistry',
        questionCount: 5,
        submittedCount: 4,
        passedCount: 1,
        failedCount: 3,
        averageScore: 38,
        passMark: 50,
        passRate: 25
      };
      const biology = {
        examId: 'exam-3',
        title: 'Biology Test',
        gradeLevel: 11,
        subject: 'Biology',
        questionCount: 5,
        submittedCount: 5,
        passedCount: 3,
        failedCount: 2,
        averageScore: 55,
        passMark: 50,
        passRate: 60
      };
      return Promise.resolve({
        data: {
          examSummaries: [chemistry, physics, biology],
          lowestPassRate: [chemistry, biology],
          highestPassRate: [physics, biology, chemistry]
        }
      });
    }
    return Promise.reject(new Error(`Unexpected GET ${url}`));
  });
});

afterEach(() => {
  cleanup();
});

function renderPage() {
  return render(
    <MemoryRouter>
      <ExamOversight />
    </MemoryRouter>
  );
}

describe('ExamOversight panels', () => {
  it('shows all exams read-only for the academic coordinator', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /All Exams/i }));
    await screen.findByText('Physics Midterm');
    expect(screen.getByRole('cell', { name: 'Aisha Bekele' })).toBeTruthy();
    expect(screen.getByText(/^Physics · Grade 11/)).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /Questions/i }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: /Results/i }).length).toBeGreaterThan(0);
    // Oversight roles never get edit or delete controls.
    expect(screen.queryByRole('button', { name: /Delete/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Edit exam/i })).toBeNull();
  });

  it('renders the results publication panel', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /Results & Publication/i }));
    await screen.findByText('Awaiting release');
    expect(screen.getByRole('link', { name: /View Results/i }).getAttribute('href')).toBe('/academics/exam-results/exam-1');
    // Academics are not the creator and not the director, so publication
    // actions stay hidden until the server permits them.
    expect(screen.queryByRole('button', { name: /Release Now/i })).toBeNull();
  });

  it('renders the calendar and assessment insights panels', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /Calendar/i }));
    await screen.findByText('Exam Calendar');
    expect(screen.getByText('Physics Midterm')).toBeTruthy();
    expect(screen.getByText(/Physics · Grade 11/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Assessment Insights/i }));
    await screen.findByText('73.5%');
    expect(screen.getAllByText('100.0%').length).toBeGreaterThan(0);
  });

  it('prints class results from only the exam and section, limited to the current academic year', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /Print Results/i }));

    const examSelect = await screen.findByLabelText('Exam to print');
    await screen.findByRole('option', { name: 'Physics — Physics Midterm (Grade 11)' });
    // Old academic-year papers never appear in the print picker.
    expect(screen.queryByRole('option', { name: /Last Year Physics/i })).toBeNull();
    // There is no separate grade picker: the exam carries its own grade.
    expect(screen.queryByRole('combobox', { name: /^Grade/i })).toBeNull();

    fireEvent.change(examSelect, { target: { value: 'exam-1' } });
    const sectionA = await screen.findByRole('checkbox', { name: 'Section A' });
    const sectionB = screen.getByRole('checkbox', { name: 'Section B' });
    expect(sectionA.disabled).toBe(false);
    expect(sectionB.disabled).toBe(false);

    fireEvent.click(sectionA);

    await screen.findByText('Sara Kebede');
    expect(screen.getByText('STU1001')).toBeTruthy();
    expect(screen.getByText('80%')).toBeTruthy();
    expect(screen.getAllByText(/Physics — Physics Midterm/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Grade 11 · Section A · Pass mark 8 \/ 10 \(80%\)/i)).toBeTruthy();
    // Hana is also in section A and failed; Dawit in section B is excluded.
    expect(screen.getByText('Hana Tesfaye')).toBeTruthy();
    expect(screen.queryByText('Dawit Alemu')).toBeNull();
    // 80% of a 10-mark paper is a raw pass mark of 8.
    expect(screen.getByTestId('print-stat-pass-mark-A').textContent).toBe('8 / 10');
    // Summary statistics reflect only the selected section and its pass mark.
    expect(screen.getByTestId('print-stat-sat-A').textContent).toBe('2');
    expect(screen.getByTestId('print-stat-passed-A').textContent).toBe('1');
    expect(screen.getByTestId('print-stat-failed-A').textContent).toBe('1');
    expect(screen.getByTestId('print-stat-pass-rate-A').textContent).toBe('50.0%');
    expect(screen.getByTestId('print-stat-fail-rate-A').textContent).toBe('50.0%');
    expect(screen.getByTestId('print-stat-average-A').textContent).toBe('67.5%');
    // Each student shows how many questions they got right out of the total.
    expect(screen.getByTestId('print-correct-STU1001').textContent).toBe('8 / 10');
    expect(screen.getByTestId('print-correct-STU1003').textContent).toBe('5 / 10');
    // The ambiguous Result column was removed; colour + percentage convey it.
    expect(screen.queryByRole('columnheader', { name: 'Result' })).toBeNull();
    expect(screen.getByRole('columnheader', { name: 'Correct Answers' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Print Class Sheet/i }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    printSpy.mockRestore();
  });

  it('prints multiple selected sections in one job as separate sheets without mixing rows', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /Print Results/i }));
    const examSelect = await screen.findByLabelText('Exam to print');
    await screen.findByRole('option', { name: 'Physics — Physics Midterm (Grade 11)' });
    fireEvent.change(examSelect, { target: { value: 'exam-1' } });

    const sectionA = await screen.findByRole('checkbox', { name: 'Section A' });
    const sectionB = screen.getByRole('checkbox', { name: 'Section B' });
    fireEvent.click(sectionA);
    fireEvent.click(sectionB);

    const blockA = await screen.findByTestId('print-section-A');
    const blockB = screen.getByTestId('print-section-B');

    // Section A keeps its own students and stats.
    expect(within(blockA).getByText('Sara Kebede')).toBeTruthy();
    expect(within(blockA).getByText('Hana Tesfaye')).toBeTruthy();
    expect(within(blockA).queryByText('Dawit Alemu')).toBeNull();
    expect(within(blockA).getByTestId('print-stat-sat-A').textContent).toBe('2');
    expect(within(blockA).getByTestId('print-stat-pass-rate-A').textContent).toBe('50.0%');

    // Section B keeps only its own student and separate pass/fail stats.
    expect(within(blockB).getByText('Dawit Alemu')).toBeTruthy();
    expect(within(blockB).queryByText('Sara Kebede')).toBeNull();
    expect(within(blockB).queryByText('Hana Tesfaye')).toBeNull();
    expect(within(blockB).getByTestId('print-stat-sat-B').textContent).toBe('1');
    expect(within(blockB).getByTestId('print-stat-passed-B').textContent).toBe('0');
    expect(within(blockB).getByTestId('print-stat-failed-B').textContent).toBe('1');
    expect(within(blockB).getByTestId('print-stat-pass-rate-B').textContent).toBe('0.0%');
    expect(within(blockB).getByTestId('print-stat-average-B').textContent).toBe('60.0%');

    fireEvent.click(screen.getByRole('button', { name: /Print Class Sheet/i }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    printSpy.mockRestore();
  });

  it('filters exams from the search field and exposes row actions in the three-dot menu', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /All Exams/i }));
    const search = await screen.findByLabelText('Search exams');
    fireEvent.change(search, { target: { value: 'Physics' } });

    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/exam-oversight/exams', expect.objectContaining({
        params: expect.objectContaining({ q: 'Physics', page: 1 })
      }));
    });

    const triggers = screen.getAllByRole('button', { name: 'Exam actions' });
    fireEvent.click(triggers[0]);
    const menu = await screen.findByRole('menu', { name: 'Exam actions' });
    expect(within(menu).getByRole('menuitem', { name: /View details/i })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: /Open questions/i }).getAttribute('href'))
      .toBe('/academics/exam-questions/exam-1');
    expect(within(menu).getByRole('menuitem', { name: /View results/i }).getAttribute('href'))
      .toBe('/academics/exam-results/exam-1');
    expect(within(menu).getByRole('menuitem', { name: /Live monitor/i })).toBeTruthy();
  });

  it('filters the publication list by status and supports publication controls for directors', async () => {
    roleState.value = { base: '/admin', isDirector: true, isAcademic: false };
    api.put.mockResolvedValue({ data: {} });
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /Results & Publication/i }));
    await screen.findByText('Awaiting release');

    const publicationSelect = screen.getByLabelText('Filter by publication status');
    fireEvent.change(publicationSelect, { target: { value: 'released' } });
    expect(screen.getByText('No results match these filters')).toBeTruthy();
    fireEvent.change(publicationSelect, { target: { value: 'awaiting' } });
    expect(await screen.findByText('Awaiting release')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Result actions' }));
    const menu = await screen.findByRole('menu', { name: 'Result actions' });
    expect(within(menu).getByRole('menuitem', { name: /Schedule release/i })).toBeTruthy();
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Release results now/i }));

    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith(
        '/admin/exams/exam-1/results-release',
        expect.objectContaining({ releaseDate: expect.any(String) })
      );
    });
  });

  it('navigates calendar months and searches insights', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /Calendar/i }));
    await screen.findByText('Exam Calendar');
    const callsBefore = api.get.mock.calls.filter(([url]) => url === '/exam-oversight/calendar').length;
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    await waitFor(() => {
      const calls = api.get.mock.calls.filter(([url]) => url === '/exam-oversight/calendar');
      expect(calls.length).toBeGreaterThan(callsBefore);
    });

    fireEvent.click(screen.getByRole('button', { name: /Assessment Insights/i }));
    const search = await screen.findByLabelText('Search assessment insights');
    fireEvent.change(search, { target: { value: 'Chemistry' } });
    expect((await screen.findAllByText('Chemistry Quiz')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Physics Midterm')).toBeNull();
    fireEvent.change(search, { target: { value: 'History' } });
    expect(await screen.findByText('No assessment data available')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'Physics' } });
    expect(await screen.findByText('73.5%')).toBeTruthy();
  });

  it('keeps high-pass papers out of Priority support and colour-codes review levels', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /Assessment Insights/i }));
    await screen.findByText('73.5%');

    const priority = screen.getByText('Priority support').closest('article');
    const highest = screen.getByText('Highest pass rate').closest('article');

    // A 100% paper belongs in Highest pass rate, never in Priority support.
    expect(within(priority).queryByText('Physics Midterm')).toBeNull();
    expect(within(highest).getByText('Physics Midterm')).toBeTruthy();

    // Only papers below the 80% healthy threshold are listed, lowest first.
    const priorityItems = [...priority.querySelectorAll('.exo-rank-item')];
    expect(priorityItems).toHaveLength(2);
    expect(priorityItems.map((item) => item.querySelector('strong')?.textContent))
      .toEqual(['Chemistry Quiz', 'Biology Test']);

    // The card gives subject context, severity and how many students missed the pass mark.
    const chemistry = within(priority).getByText('Chemistry Quiz').closest('.exo-rank-item');
    expect(within(chemistry).getByText('Chemistry · Grade 11 · 4 submitted')).toBeTruthy();
    expect(within(chemistry).getByText('3 of 4 below pass mark')).toBeTruthy();
    expect(within(chemistry).getByText('Critical').className).toContain('exo-rank-flag--red');
    expect(within(chemistry).getByText('25.0%').className).toContain('exo-rank-rate--red');
    expect(within(chemistry).queryByText('Needs attention')).toBeNull();

    const biology = within(priority).getByText('Biology Test').closest('.exo-rank-item');
    expect(within(biology).getByText('Biology · Grade 11 · 5 submitted')).toBeTruthy();
    expect(within(biology).getByText('2 of 5 below pass mark')).toBeTruthy();
    expect(within(biology).getByText('Needs attention').className).toContain('exo-rank-flag--amber');
    expect(within(biology).getByText('60.0%').className).toContain('exo-rank-rate--amber');

    const physics = within(highest).getByText('Physics Midterm').closest('.exo-rank-item');
    expect(within(physics).getByText('On track').className).toContain('exo-rank-flag--green');
    expect(within(physics).getByText('100.0%').className).toContain('exo-rank-rate--green');
  });
});
