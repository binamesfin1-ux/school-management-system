// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import PracticeQuizzes from './PracticeQuizzes';
import api from '../../api';

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() }
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ session: { role: 'homeroom_teacher', admin_id: 'teacher-1' } })
}));

vi.mock('../../components/ModelSelector', () => ({ default: () => null }));

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockImplementation((url) => {
    if (url === '/admin/practice-quizzes') return Promise.resolve({ data: { quizzes: [] } });
    return Promise.reject(new Error(`Unexpected GET ${url}`));
  });
  api.post.mockImplementation((url) => {
    if (url === '/admin/practice-quizzes') {
      return Promise.resolve({ data: { quiz: { _id: 'quiz-new' } } });
    }
    if (url === '/admin/practice-quizzes/quiz-new/generate') {
      return Promise.resolve({ data: { started: true } });
    }
    return Promise.reject(new Error(`Unexpected POST ${url}`));
  });
});

afterEach(() => {
  cleanup();
});

describe('PracticeQuizzes AI generation', () => {
  it('saves an unsaved quiz as a draft before requesting AI questions', async () => {
    render(<PracticeQuizzes />);

    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/admin/practice-quizzes'));

    fireEvent.change(screen.getByLabelText('Quiz title'), { target: { value: 'Fractions review' } });
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Mathematics' } });
    fireEvent.change(screen.getByLabelText('Grade'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText(/Instructions for the AI/i), {
      target: { value: 'Use real-world examples.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'True / false' }));
    fireEvent.change(screen.getByLabelText('How many'), { target: { value: '6' } });

    fireEvent.click(screen.getByRole('button', { name: /Generate with AI/i }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/admin/practice-quizzes/quiz-new/generate', {
        count: 6,
        model: '',
        instructions: 'Use real-world examples.',
        questionTypes: ['mcq', 'true_false']
      });
    });

    // The quiz was created first, not after the user manually saved it.
    const createCall = api.post.mock.calls.find(([url]) => url === '/admin/practice-quizzes');
    expect(createCall).toBeTruthy();
    expect(createCall[1]).toMatchObject({
      title: 'Fractions review',
      subject: 'Mathematics',
      gradeLevel: 7
    });
    expect(api.post.mock.invocationCallOrder[0]).toBeLessThan(
      api.post.mock.invocationCallOrder.find(
        (_, index) => api.post.mock.calls[index][0].endsWith('/generate')
      )
    );
    expect(screen.queryByText(/Save the quiz first/i)).toBeNull();
  });

  it('explains what is missing instead of generating without quiz details', async () => {
    render(<PracticeQuizzes />);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/admin/practice-quizzes'));

    fireEvent.click(screen.getByRole('button', { name: /Generate with AI/i }));

    expect(await screen.findByText(/Add a quiz title, subject and grade/i)).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
  });
});
