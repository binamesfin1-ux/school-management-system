// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import ExamResultsPremium from './ExamResultsPremium';
import api from '../../../api';

vi.mock('../../../api', () => ({
  default: { get: vi.fn(), put: vi.fn() }
}));

vi.mock('react-router-dom', () => ({
  useParams: () => ({ examId: 'exam-1' }),
  Link: ({ children, ...props }) => <a {...props}>{children}</a>
}));

vi.mock('../../../utils/portal', () => ({
  useRoleFlags: () => ({ base: '/admin' })
}));

const exam = {
  _id: 'exam-1',
  title: 'Biology Paper',
  gradeLevel: 11,
  durationMinutes: 30,
  resultsReleasedAt: null
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('ExamResultsPremium', () => {
  it('renders nested result rows and legacy review answers without going blank', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/admin/exams/exam-1/results') {
        return Promise.resolve({
          data: {
            exam,
            // Nested-only shape: this is what the old endpoint returned and what
            // used to leave the table blank.
            results: [{
              session: {
                _id: 'session-1',
                status: 'submitted',
                score: 80,
                endTime: '2026-12-20T10:00:00.000Z',
                cheatFlags: 1
              },
              student: {
                studentId: 'STU1001',
                firstName: 'Sara',
                lastName: 'Kebede',
                grade: 11,
                section: 'A'
              },
              name: 'Sara Kebede'
            }]
          }
        });
      }
      if (url === '/admin/exams/results/session-1') {
        return Promise.resolve({
          data: {
            review: [{
              question: {
                _id: 'q1',
                questionText: 'What is $2 + 2$?',
                questionType: 'mcq',
                options: ['3', '4'],
                correctAnswer: '1',
                points: 2
              },
              myAnswer: '1',
              myAnswerIndex: 1,
              correctAnswerIndex: 1,
              isCorrect: true,
              pointsEarned: 2
            }]
          }
        });
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`));
    });

    render(<ExamResultsPremium />);

    await screen.findByText('Sara Kebede');
    expect(screen.getByText(/STU1001/)).toBeTruthy();
    expect(screen.getByText('80%')).toBeTruthy();
    expect(screen.getByText('submitted')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /View Answers/i }));
    await screen.findByText(/2 \/ 2 pts/i);
    expect(screen.getAllByText('4').length).toBeGreaterThan(0);
    expect(api.get).toHaveBeenCalledWith('/admin/exams/results/session-1');
  });

  it('renders flat result rows and server-provided answers directly', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/admin/exams/exam-1/results') {
        return Promise.resolve({
          data: {
            exam,
            results: [{
              sessionId: 'session-2',
              studentId: 'STU1002',
              studentName: 'Dawit Alemu',
              grade: 11,
              section: 'B',
              status: 'submitted',
              score: 55,
              submittedAt: '2026-12-20T11:00:00.000Z',
              cheatFlags: 0
            }]
          }
        });
      }
      if (url === '/admin/exams/results/session-2') {
        return Promise.resolve({
          data: {
            answers: [{
              questionId: 'q2',
              questionText: 'Name the organelle.',
              studentAnswer: 'Mitochondria',
              correctAnswer: 'Mitochondria',
              isCorrect: true,
              pointsEarned: 3,
              points: 3
            }]
          }
        });
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`));
    });

    render(<ExamResultsPremium />);

    await screen.findByText('Dawit Alemu');
    expect(screen.getByText('55%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /View Answers/i }));
    await waitFor(() => {
      expect(screen.getAllByText('Mitochondria').length).toBeGreaterThan(0);
    });
    expect(screen.getByText(/3 \/ 3 pts/i)).toBeTruthy();
  });
});
