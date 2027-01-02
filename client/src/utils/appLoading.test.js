import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  beginAppLoading,
  endAppLoading,
  getAppLoadingCount,
  resetAppLoading,
  subscribeAppLoading,
  trackAppLoading
} from './appLoading';

beforeEach(() => {
  resetAppLoading();
});

describe('app loading tracker', () => {
  it('counts overlapping work and only reaches zero when every request finishes', () => {
    expect(getAppLoadingCount()).toBe(0);
    beginAppLoading();
    beginAppLoading();
    expect(getAppLoadingCount()).toBe(2);
    endAppLoading();
    expect(getAppLoadingCount()).toBe(1);
    endAppLoading();
    expect(getAppLoadingCount()).toBe(0);
    endAppLoading();
    expect(getAppLoadingCount()).toBe(0);
  });

  it('notifies subscribers and stops after unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeAppLoading(listener);

    const finish = trackAppLoading();
    expect(getAppLoadingCount()).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);

    finish();
    finish();
    expect(getAppLoadingCount()).toBe(0);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    beginAppLoading();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
