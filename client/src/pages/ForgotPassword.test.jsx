// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ForgotPassword from './ForgotPassword';
import api from '../api';

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn() }
}));

const SCHOOL = { _id: 'school-1', name: 'Test High School' };

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/forgot-password']}>
      <ForgotPassword />
    </MemoryRouter>
  );
}

async function waitForSchoolReady() {
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Send verification code' }).disabled).toBe(false);
  });
}

function enterOtp(code) {
  for (let index = 0; index < code.length; index += 1) {
    const boxes = screen.getAllByLabelText(/^Digit \d of 6$/);
    fireEvent.change(boxes[index], { target: { value: code[index] } });
  }
}

function otpStartResponse(overrides = {}) {
  return {
    data: {
      ok: true,
      sent: true,
      challengeToken: 'challenge-1',
      emailHints: ['sa•••@example.com'],
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      resendAvailableAt: new Date(Date.now() + 30 * 1000).toISOString(),
      otpLength: 6,
      message: 'If those details match an account with an email on file, a 6-digit code is on its way.',
      ...overrides
    }
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.get.mockResolvedValue({ data: { schools: [SCHOOL] } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Email OTP account recovery', () => {
  it('locates by username, rejects a wrong code without success UI, then verifies, animates and resets', async () => {
    const rejectWrong = vi.fn().mockRejectedValue({
      response: {
        data: {
          error: 'That code is not correct. Check the email and try again. 4 attempts remaining.',
          code: 'otp_incorrect',
          attemptsRemaining: 4
        }
      }
    });
    api.post
      .mockResolvedValueOnce(otpStartResponse())
      .mockImplementationOnce(rejectWrong)
      .mockResolvedValueOnce({
        data: {
          ok: true,
          verified: true,
          resetToken: 'reset-grant-1',
          expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
          username: 'STU4001',
          studentId: 'STU4001',
          userType: 'student',
          displayName: 'Sara Bekele'
        }
      })
      .mockResolvedValueOnce({ data: { ok: true, username: 'STU4001' } });

    const { container } = renderPage();
    await waitForSchoolReady();

    expect(screen.getByText('Find your account')).toBeTruthy();
    expect(screen.queryByText(/emailed reset link/i)).toBeNull();
    expect(screen.getByLabelText('School').value).toBe(SCHOOL._id);

    fireEvent.change(screen.getByLabelText('Username or student ID'), { target: { value: '  STU4001  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send verification code' }));

    await screen.findByText('Check your email');
    expect(api.post).toHaveBeenNthCalledWith(1, '/auth/recovery/email/start', {
      schoolId: SCHOOL._id,
      username: 'STU4001'
    });
    expect(screen.getByText(/sa•+@example\.com/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Resend in \d+s/ }).disabled).toBe(true);
    expect(screen.getByText(/Code expires in 10:00|Code expires in 09:5\d/)).toBeTruthy();

    enterOtp('123456');
    await screen.findByText(/That code is not correct/);
    expect(api.post).toHaveBeenNthCalledWith(2, '/auth/recovery/email/verify', {
      challengeToken: 'challenge-1',
      otp: '123456'
    });

    // A wrong code must never show the circle or success copy, and the boxes clear.
    expect(container.querySelector('.rc-orbit')).toBeNull();
    expect(screen.queryByText('Success')).toBeNull();
    expect(screen.getByText('Check your email')).toBeTruthy();
    for (const box of screen.getAllByLabelText(/^Digit \d of 6$/)) {
      expect(box.value).toBe('');
    }
    expect(screen.getByText('4 attempts left')).toBeTruthy();

    enterOtp('654321');
    await screen.findByText('Success');
    expect(api.post).toHaveBeenNthCalledWith(3, '/auth/recovery/email/verify', {
      challengeToken: 'challenge-1',
      otp: '654321'
    });

    const orbit = screen.getByRole('img', { name: /Six code boxes arranged in a circle/i });
    expect(orbit).toBeTruthy();
    const nodes = orbit.querySelectorAll('.rc-orbit-node');
    expect(nodes).toHaveLength(6);
    expect([...nodes].map((node) => node.textContent).join('')).toBe('654321');
    expect(orbit.querySelectorAll('.rc-orbit-link')).toHaveLength(3);
    expect(screen.getByText('STU4001')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Choose a new password/ }));
    expect(await screen.findByText('Choose a new password')).toBeTruthy();
    expect(screen.getByText('Code verified')).toBeTruthy();

    // Client-side validation keeps the grant untouched until both fields agree.
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'NewPass123' } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Different123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update password' }));
    expect(await screen.findByText('The two passwords do not match.')).toBeTruthy();
    expect(api.post).toHaveBeenCalledTimes(3);

    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'NewPass123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update password' }));
    expect(await screen.findByText('Password updated')).toBeTruthy();
    expect(api.post).toHaveBeenNthCalledWith(4, '/auth/recovery/reset', {
      resetToken: 'reset-grant-1',
      password: 'NewPass123',
      confirmPassword: 'NewPass123'
    });

    const signIn = screen.getByRole('link', { name: 'Go to sign in' });
    expect(signIn.getAttribute('href')).toBe('/login');
  });

  it('lets a visitor who forgot their username locate the account by full name', async () => {
    api.post.mockResolvedValueOnce(otpStartResponse({
      emailHints: ['sa•••@example.com', 'ha•••@example.com']
    }));

    renderPage();
    await waitForSchoolReady();

    fireEvent.click(screen.getByRole('button', { name: 'I forgot my username' }));
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: '  Sara Bekele ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send verification code' }));

    await screen.findByText('Check your email');
    const [, body] = api.post.mock.calls[0];
    expect(api.post).toHaveBeenCalledWith('/auth/recovery/email/start', {
      schoolId: SCHOOL._id,
      fullName: 'Sara Bekele'
    });
    expect(body).not.toHaveProperty('username');
    expect(screen.getByText(/We sent a 6-digit code to each matching email on file/)).toBeTruthy();
    expect(screen.getByText(/sa•+@example\.com, ha•+@example\.com/)).toBeTruthy();
  });

  it('keeps question-based recovery available alongside the email code flow', async () => {
    renderPage();
    await waitForSchoolReady();

    fireEvent.click(screen.getByRole('button', { name: 'Answer recovery questions instead' }));
    expect(await screen.findByText('Recover your account')).toBeTruthy();
    expect(screen.getByLabelText('Username')).toBeTruthy();
    expect(screen.queryByText('Find your account')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Use an email verification code instead' }));
    expect(await screen.findByText('Find your account')).toBeTruthy();
    expect(screen.getByText('I forgot my username')).toBeTruthy();
  });
});
