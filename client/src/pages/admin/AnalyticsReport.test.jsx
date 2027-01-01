// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AnalyticsReport from './AnalyticsReport';
import api from '../../api';

vi.mock('../../api', () => ({
  default: { get: vi.fn() },
  WS_URL: 'ws://localhost/ws',
  assetUrl: (value) => value
}));

// The page only needs the director flag for its class-level section; the real
// hook reads an auth context this test does not mount.
vi.mock('../../utils/portal', () => ({
  useRoleFlags: () => ({ isDirector: true })
}));

const school = {
  year: '2026',
  generatedAt: '2026-12-15T09:00:00.000Z',
  totals: { students: 10, activeStudents: 10, evaluatedStudents: 8, teachers: 2, subjects: 3, examsRun: 1 },
  performance: {
    schoolAverage: 65,
    passRate: 62,
    failRate: 38,
    passed: { count: 5 },
    failed: { count: 3 }
  },
  gender: { male: 5, female: 5, maleAverage: 63, femaleAverage: 67, gap: -4 },
  grades: [{
    grade: 9, passMark: 50, totalStudents: 5, male: 2, female: 3,
    evaluatedStudents: 5, passedStudents: 3, failedStudents: 2,
    passedMale: 1, passedFemale: 2, failedMale: 1, failedFemale: 1,
    passRate: 60, failRate: 40, malePassRate: 50, femalePassRate: 67,
    average: 64, sem1Average: 60, sem2Average: 64.5, trend: 4.5,
    weakestSubjects: [{ name: 'Mathematics', average: 52 }]
  }],
  subjects: [],
  topPerformers: [],
  trends: {
    risers: [
      { studentId: 'S1', fullName: 'Sara Kebede', grade: 11, section: 'A', sem1Average: 60, sem2Average: 78, trend: 18, profileImage: null },
      { studentId: 'S2', fullName: 'Dawit Alemu', grade: 10, section: 'B', sem1Average: 55, sem2Average: 66, trend: 11, profileImage: null }
    ],
    decliners: [
      { studentId: 'S3', fullName: 'Hana Tesfaye', grade: 12, section: 'A', sem1Average: 80, sem2Average: 70, trend: -10, profileImage: null }
    ],
    sem1Average: 61.2,
    sem2Average: 64.5,
    gradesMoving: [
      { grade: 10, trend: -2.5, sem1Average: 66, sem2Average: 63.5 },
      { grade: 9, trend: 4.5, sem1Average: 60, sem2Average: 64.5 }
    ]
  },
  attendance: {
    windowDays: 90, schoolRate: 88, recordCount: 30, studentsTracked: 8,
    correlation: { coefficient: 0.2, strength: 'weak', studentCount: 8 },
    bands: [], grades: []
  },
  teachers: [],
  risk: [
    { level: 'Safe', count: 6, failedCount: 0, average: 72 },
    { level: 'Watch', count: 2, failedCount: 1, average: 58 }
  ],
  failedStudents: []
};

const findings = (overrides) => ({ detail: 'Recorded data supports this.', recommendation: null, metric: null, ...overrides });

const insights = {
  year: '2026',
  generatedAt: '2026-12-15T09:00:00.000Z',
  aiUsed: true,
  total: 6,
  narrative: {
    summary: 'The school is improving overall while grade 10 slipped.',
    strengths: 'Grade 9 gained the most ground.',
    concerns: 'Grade 10 lost ground for the second term running.',
    recommendations: '1. Review the grade 10 mathematics sequence\n2. Check attendance in grade 10'
  },
  categories: [
    {
      category: 'summary',
      findings: [findings({ severity: 'info', title: 'School pass rate is 62%', metric: 62 })]
    },
    {
      category: 'at-risk-grades',
      findings: [
        findings({ severity: 'critical', title: 'Grade 9 pass rate is 60%', metric: 60 }),
        findings({ severity: 'warning', title: 'Grade 9 mathematics average is 52', metric: 52 }),
        findings({ severity: 'warning', title: 'Two grade 9 students are failing', metric: 2 }),
        findings({ severity: 'info', title: 'Grade 9 attendance is steady', metric: 90 })
      ]
    },
    {
      category: 'improvement-trends',
      findings: [findings({ severity: 'info', title: 'Grade 9 improved 4.5 points', metric: 4.5 })]
    }
  ]
};

function mockNetwork() {
  api.get.mockImplementation((url) => {
    if (url === '/analytics/school') return Promise.resolve({ data: school });
    if (url === '/analytics/insights') return Promise.resolve({ data: insights });
    if (url === '/analytics/failed-students') {
      return Promise.resolve({ data: { total: 0, students: [], page: 1, perPage: 20 } });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/admin/analytics-report']}>
      <AnalyticsReport />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockNetwork();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Analytics report improvement trends', () => {
  it('tells the semester story in one bridge and names both mover directions', async () => {
    renderPage();

    expect(await screen.findByText('The school gained 3.3 points between semesters')).toBeTruthy();
    expect(screen.getByText('Semester 1')).toBeTruthy();
    expect(screen.getByText('Semester 2')).toBeTruthy();

    const climbers = screen.getByText(/Climbers/).closest('.ar-mover-col');
    expect(within(climbers).getByText('Sara Kebede')).toBeTruthy();
    expect(within(climbers).getByText('+18')).toBeTruthy();

    const slipped = screen.getByText(/Slipped/).closest('.ar-mover-col');
    expect(within(slipped).getByText('Hana Tesfaye')).toBeTruthy();
    expect(within(slipped).getByText('-10')).toBeTruthy();

    // The foot reports both directions by grade, not just the net number.
    expect(screen.getByText(/grades? improved/)).toBeTruthy();
    expect(screen.getByText('declined').closest('.ar-down').textContent).toBe('1 declined');

    // Movement by grade reads clearly as one row per grade, with the semester
    // averages and signed point change spelled out rather than drawn as a
    // compressed horizontal sketch.
    const grade9 = screen.getByRole('img', { name: 'Grade 9: 60 → 64.5 average, up 4.5 pts' });
    const grade10 = screen.getByRole('img', { name: 'Grade 10: 66 → 63.5 average, down 2.5 pts' });
    expect(grade9.compareDocumentPosition(grade10) & 4).toBeTruthy();
    expect(screen.getByText('+4.5 pts')).toBeTruthy();
    expect(screen.getByText('-2.5 pts')).toBeTruthy();
    expect(screen.getByText('60 → 64.5')).toBeTruthy();
    expect(screen.getByText('66 → 63.5')).toBeTruthy();
  });
});

describe('Analytics report insights', () => {
  it('summarises the narrative, actions and severity counts', async () => {
    renderPage();

    expect(await screen.findByText('The school is improving overall while grade 10 slipped.')).toBeTruthy();
    expect(screen.getByText('Grade 9 gained the most ground.')).toBeTruthy();
    expect(screen.getByText('Grade 10 lost ground for the second term running.')).toBeTruthy();

    const steps = screen.getByText('What to do next').parentElement.querySelectorAll('li');
    expect(steps.length).toBe(2);
    expect(steps[0].textContent).toContain('Review the grade 10 mathematics sequence');
    expect(steps[1].textContent).toContain('Check attendance in grade 10');

    const allButton = screen.getByRole('button', { name: /^All 6$/ });
    expect(allButton.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^Critical 1$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Warning 2$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Info 3$/ })).toBeTruthy();
  });

  it('filters the board by severity without losing the summary', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /^Critical 1$/ }));

    expect(screen.getByText('Grade 9 pass rate is 60%')).toBeTruthy();
    expect(screen.queryByText('School pass rate is 62%')).toBeNull();
    expect(screen.queryByText('Grade 9 improved 4.5 points')).toBeNull();
    expect(screen.getByText(/1 of 6 signals shown/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^All 6$/ }));
    expect(await screen.findByText('School pass rate is 62%')).toBeTruthy();
  });

  it('previews three findings per category and reveals the rest on demand', async () => {
    renderPage();

    expect(await screen.findByText('Grade 9 pass rate is 60%')).toBeTruthy();
    expect(screen.queryByText('Grade 9 attendance is steady')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Show 1 more/ }));
    expect(await screen.findByText('Grade 9 attendance is steady')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Show fewer/ })).toBeTruthy();
  });
});
