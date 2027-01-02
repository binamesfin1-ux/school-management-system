// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PullToRefresh from './PullToRefresh';
import {
  PULL_MAX,
  PULL_THRESHOLD,
  isPullToRefreshAllowed,
  pullDistance
} from '../utils/pullToRefresh';

function renderAt(path, onRefresh = vi.fn()) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <PullToRefresh onRefresh={onRefresh} />
    </MemoryRouter>
  );
  return onRefresh;
}

function touch(clientY) {
  return { touches: [{ clientY, clientX: 100 }] };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
});

describe('pull-to-refresh rules', () => {
  it('allows every page except an open exam sheet', () => {
    expect(isPullToRefreshAllowed('/student/dashboard')).toBe(true);
    expect(isPullToRefreshAllowed('/admin/ai-tools')).toBe(true);
    expect(isPullToRefreshAllowed('/login')).toBe(true);
    expect(isPullToRefreshAllowed('/student/exam-session/abc123')).toBe(false);
    expect(isPullToRefreshAllowed('/student/exam-session/')).toBe(false);
    expect(isPullToRefreshAllowed('/student/exam-session')).toBe(false);
    expect(isPullToRefreshAllowed('/student/exam-session-old')).toBe(true);
  });

  it('applies resistance and caps the pull distance', () => {
    expect(pullDistance(-20)).toBe(0);
    expect(pullDistance(80)).toBe(40);
    expect(pullDistance(1000)).toBe(PULL_MAX);
  });
});

describe('PullToRefresh component', () => {
  it('reloads after a full downward pull on a normal page', () => {
    vi.useFakeTimers();
    const onRefresh = renderAt('/student/dashboard');

    fireEvent.touchStart(document, touch(100));
    fireEvent.touchMove(document, touch(100 + PULL_THRESHOLD * 2 + 10));
    expect(document.querySelector('.pull-refresh').textContent).toContain('Release to refresh');
    fireEvent.touchEnd(document, { touches: [] });

    act(() => { vi.advanceTimersByTime(200); });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('ignores short pulls and pulls when the page is already scrolled', () => {
    vi.useFakeTimers();
    const onRefresh = renderAt('/student/dashboard');

    fireEvent.touchStart(document, touch(100));
    fireEvent.touchMove(document, touch(120));
    fireEvent.touchEnd(document, { touches: [] });
    act(() => { vi.advanceTimersByTime(300); });
    expect(onRefresh).not.toHaveBeenCalled();

    Object.defineProperty(window, 'scrollY', { configurable: true, value: 240 });
    fireEvent.touchStart(document, touch(100));
    fireEvent.touchMove(document, touch(500));
    fireEvent.touchEnd(document, { touches: [] });
    act(() => { vi.advanceTimersByTime(300); });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('never refreshes an open exam sheet', () => {
    vi.useFakeTimers();
    const onRefresh = renderAt('/student/exam-session/exam-1');
    expect(document.querySelector('.pull-refresh')).toBeNull();

    fireEvent.touchStart(document, touch(100));
    fireEvent.touchMove(document, touch(500));
    fireEvent.touchEnd(document, { touches: [] });
    act(() => { vi.advanceTimersByTime(300); });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('does not hijack touches inside inputs', () => {
    vi.useFakeTimers();
    const onRefresh = renderAt('/student/dashboard');
    const input = document.createElement('input');
    document.body.appendChild(input);

    fireEvent.touchStart(input, touch(100));
    fireEvent.touchMove(input, touch(500));
    fireEvent.touchEnd(input, { touches: [] });
    act(() => { vi.advanceTimersByTime(300); });
    expect(onRefresh).not.toHaveBeenCalled();
    input.remove();
  });
});
