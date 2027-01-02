// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import api, { apiRequestUrl, assetUrl, authHeaders } from './api';
import { getAppLoadingCount, resetAppLoading } from './utils/appLoading';

function header(config, name) {
  return typeof config.headers.get === 'function'
    ? config.headers.get(name)
    : config.headers[name];
}

async function requestConfig(path, options = {}) {
  let seen;
  await api.get(path, {
    ...options,
    adapter: (config) => {
      seen = config;
      return Promise.resolve({ data: {}, status: 200, statusText: 'OK', headers: {}, config });
    }
  });
  return seen;
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  resetAppLoading();
});

describe('private API resource URLs', () => {
  it('does not duplicate the configured /api base for evidence paths', () => {
    const path = apiRequestUrl('/api/exams/proctor/evidence/session-1/phone.jpg');
    expect(path).toBe('/exams/proctor/evidence/session-1/phone.jpg');
    expect(api.getUri({ url: path })).toBe('/api/exams/proctor/evidence/session-1/phone.jpg');
  });

  it('leaves public asset paths and absolute URLs untouched', () => {
    expect(assetUrl('/uploads/absence/card.jpg')).toBe('/uploads/absence/card.jpg');
    expect(apiRequestUrl('http://cdn.example.test/evidence.jpg')).toBe('http://cdn.example.test/evidence.jpg');
  });
});

describe('API foreground loading tracking', () => {
  it('marks normal requests busy while in flight and clears on success or failure', async () => {
    let duringRequest = null;
    await api.get('/auth/me', {
      adapter: (config) => {
        duringRequest = getAppLoadingCount();
        return Promise.resolve({ data: {}, status: 200, statusText: 'OK', headers: {}, config });
      }
    });
    expect(duringRequest).toBe(1);
    expect(getAppLoadingCount()).toBe(0);

    await expect(api.get('/broken', {
      adapter: (config) => Promise.reject(Object.assign(new Error('failed'), { config }))
    })).rejects.toThrow('failed');
    expect(getAppLoadingCount()).toBe(0);
  });

  it('does not flash the indicator for silent background polling', async () => {
    let duringRequest = null;
    await api.get('/notifications?limit=50', {
      silent: true,
      adapter: (config) => {
        duringRequest = getAppLoadingCount();
        return Promise.resolve({ data: {}, status: 200, statusText: 'OK', headers: {}, config });
      }
    });
    expect(duringRequest).toBe(0);
    expect(getAppLoadingCount()).toBe(0);
  });
});

describe('API request authentication and workspace scope', () => {
  it('attaches the saved login token so cross-origin refreshes stay signed in', async () => {
    window.localStorage.setItem('token', 'saved-session-token');
    const config = await requestConfig('/auth/me');
    expect(header(config, 'Authorization')).toBe('Bearer saved-session-token');
  });

  it('omits Authorization when no login token is stored or an explicit one is supplied', async () => {
    const anonymous = await requestConfig('/auth/schools');
    expect(header(anonymous, 'Authorization')).toBeFalsy();

    window.localStorage.setItem('token', 'saved-session-token');
    const explicit = await requestConfig('/auth/me', {
      headers: { Authorization: 'Bearer caller-token' }
    });
    expect(header(explicit, 'Authorization')).toBe('Bearer caller-token');
  });

  it('keeps the specialist workspace tag for academics and registrar pages', async () => {
    window.localStorage.setItem('token', 'saved-session-token');
    window.history.replaceState({}, '', '/academics/exams');
    expect(header(await requestConfig('/auth/me'), 'X-Workspace')).toBe('academics');

    window.history.replaceState({}, '', '/registrar/admissions');
    expect(header(await requestConfig('/auth/me'), 'X-Workspace')).toBe('registrar');

    window.history.replaceState({}, '', '/admin/exams');
    expect(header(await requestConfig('/auth/me'), 'X-Workspace')).toBeFalsy();
  });

  it('builds bearer headers for raw streaming fetches and keeps explicit auth', () => {
    expect(authHeaders({ 'Content-Type': 'application/json' })).toEqual({
      'Content-Type': 'application/json'
    });

    window.localStorage.setItem('token', 'saved-session-token');
    expect(authHeaders({ 'Content-Type': 'application/json' })).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer saved-session-token'
    });
    expect(authHeaders({ authorization: 'Bearer caller-token' })).toEqual({
      authorization: 'Bearer caller-token'
    });
  });
});
