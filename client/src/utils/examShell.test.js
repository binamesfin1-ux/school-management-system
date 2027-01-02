// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';

afterEach(() => {
  delete window.examShell;
  vi.resetModules();
});

describe('native shell app name bridge', () => {
  it('uses the app name supplied by the desktop program or APK bridge', async () => {
    window.examShell = {
      isShell: true,
      appName: '  Exam   Center Pro ',
      shellName: 'Ignored alias',
      platform: 'android',
      version: '1.0.0'
    };

    const { examShellName } = await import('./examShell');
    expect(examShellName).toBe('Exam Center Pro');
  });

  it('reads the shellName alias, sanitises odd values and falls back for older shells', async () => {
    window.examShell = {
      isShell: true,
      shellName: 'Lab Exam App',
      platform: 'win32',
      version: '0.1.0'
    };
    expect((await import('./examShell')).examShellName).toBe('Lab Exam App');

    vi.resetModules();
    window.examShell = { isShell: true, appName: '   ', platform: 'win32', version: '0.1.0' };
    expect((await import('./examShell')).examShellName).toBe('EduOS One');

    vi.resetModules();
    delete window.examShell;
    expect((await import('./examShell')).examShellName).toBe('EduOS One');
  });
});

describe('desktop shell admin configuration bridge', () => {
  it('lets the login screen open the protected configuration window', async () => {
    const openConfig = vi.fn();
    window.examShell = {
      isShell: true,
      platform: 'win32',
      version: '0.1.0',
      openConfig
    };

    const { canOpenExamShellConfig, openExamShellConfig } = await import('./examShell');
    expect(canOpenExamShellConfig).toBe(true);
    expect(openExamShellConfig()).toBe(true);
    expect(openConfig).toHaveBeenCalledTimes(1);
  });

  it('hides the button in browsers and older shell builds', async () => {
    window.examShell = {
      isShell: true,
      platform: 'win32',
      version: '0.1.0'
    };

    const { canOpenExamShellConfig, openExamShellConfig } = await import('./examShell');
    expect(canOpenExamShellConfig).toBe(false);
    expect(openExamShellConfig()).toBe(false);
  });

  it('does not crash if the native bridge throws', async () => {
    window.examShell = {
      isShell: true,
      platform: 'win32',
      version: '0.1.0',
      openConfig: vi.fn(() => { throw new Error('ipc unavailable'); })
    };

    const { openExamShellConfig } = await import('./examShell');
    expect(openExamShellConfig()).toBe(false);
  });
});

describe('desktop shell camera check bridge', () => {
  it('returns the native camera probe result', async () => {
    window.examShell = {
      isShell: true,
      platform: 'win32',
      version: '0.1.0',
      checkCamera: vi.fn(async () => ({ ok: true, required: true, label: 'USB Camera' }))
    };

    const { canCheckExamShellCamera, checkExamShellCamera } = await import('./examShell');
    expect(canCheckExamShellCamera).toBe(true);
    await expect(checkExamShellCamera({ proctorEnabled: true })).resolves.toEqual({
      ok: true,
      required: true,
      reason: '',
      label: 'USB Camera'
    });
    expect(window.examShell.checkCamera).toHaveBeenCalledWith({ proctorEnabled: true });
  });

  it('reports a missing camera as a failed required check', async () => {
    window.examShell = {
      isShell: true,
      platform: 'win32',
      version: '0.1.0',
      checkCamera: vi.fn(async () => ({ ok: false, required: true, reason: 'NotFoundError' }))
    };

    const { checkExamShellCamera } = await import('./examShell');
    await expect(checkExamShellCamera()).resolves.toEqual({
      ok: false,
      required: true,
      reason: 'NotFoundError',
      label: ''
    });
  });

  it('does not block browsers or older shells without the bridge', async () => {
    window.examShell = { isShell: true, platform: 'win32', version: '0.1.0' };

    const { canCheckExamShellCamera, checkExamShellCamera } = await import('./examShell');
    expect(canCheckExamShellCamera).toBe(false);
    await expect(checkExamShellCamera()).resolves.toEqual({
      ok: true,
      required: false,
      skipped: 'unsupported'
    });
  });

  it('fails closed when the native check throws', async () => {
    window.examShell = {
      isShell: true,
      platform: 'win32',
      version: '0.1.0',
      checkCamera: vi.fn(async () => { throw new Error('ipc failed'); })
    };

    const { checkExamShellCamera } = await import('./examShell');
    await expect(checkExamShellCamera()).resolves.toMatchObject({
      ok: false,
      required: true,
      reason: 'camera-unavailable'
    });
  });
});

describe('desktop shell camera warning bridge', () => {
  it('subscribes to monitor warnings and passes the payload through', async () => {
    const unsubscribe = vi.fn();
    let listener = null;
    window.examShell = {
      isShell: true,
      platform: 'win32',
      version: '0.1.0',
      onCameraWarning: vi.fn((handler) => {
        listener = handler;
        return unsubscribe;
      })
    };

    const { onExamShellCameraWarning } = await import('./examShell');
    const handler = vi.fn();
    const off = onExamShellCameraWarning(handler);
    expect(window.examShell.onCameraWarning).toHaveBeenCalledTimes(1);
    listener({ reason: 'camera-dark', detail: 'The camera view is too dark.' });
    expect(handler).toHaveBeenCalledWith({ reason: 'camera-dark', detail: 'The camera view is too dark.' });
    off();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('is a harmless no-op in browsers and older shells', async () => {
    window.examShell = { isShell: true, platform: 'win32', version: '0.1.0' };

    const { onExamShellCameraWarning } = await import('./examShell');
    expect(typeof onExamShellCameraWarning(() => {})).toBe('function');
    expect(onExamShellCameraWarning(() => {})()).toBeUndefined();
  });
});

describe('active exam route lock', () => {
  it('closes every route except the open paper and exposes submit-only unlock', async () => {
    const setExamActive = vi.fn();
    window.examShell = {
      isShell: true,
      platform: 'win32',
      version: '0.1.0',
      setExamActive
    };
    const {
      activeExamRedirect,
      getActiveExamPath,
      onActiveExamChange,
      setExamActive: setActive
    } = await import('./examShell');
    const events = [];
    const unsubscribe = onActiveExamChange((value) => events.push(value));

    expect(getActiveExamPath()).toBe('');
    expect(activeExamRedirect('/student/dashboard')).toBe('');

    setActive(true, { examId: 'exam-123' });
    expect(setExamActive).toHaveBeenCalledWith(true, { examId: 'exam-123' });
    expect(getActiveExamPath()).toBe('/student/exam-session/exam-123');
    expect(activeExamRedirect('/student/exam-session/exam-123')).toBe('');
    expect(activeExamRedirect('/student/dashboard')).toBe('/student/exam-session/exam-123');
    expect(activeExamRedirect('/login')).toBe('/student/exam-session/exam-123');
    expect(events).toHaveLength(1);

    setActive(false);
    expect(setExamActive).toHaveBeenLastCalledWith(false, undefined);
    expect(getActiveExamPath()).toBe('');
    expect(activeExamRedirect('/student/dashboard')).toBe('');
    expect(events).toHaveLength(2);

    unsubscribe();
    setActive(true, { examId: 'exam-456' });
    expect(events).toHaveLength(2);
  });

  it('guards routes in a browser and handles malformed exam ids safely', async () => {
    delete window.examShell;
    const {
      activeExamRedirect,
      getActiveExamPath,
      setExamActive: setActive
    } = await import('./examShell');

    setActive(true, { examId: '../../dashboard' });
    expect(getActiveExamPath()).toBe('/student/exam-session');
    expect(activeExamRedirect('/student/exam-session/real-id')).toBe('');
    expect(activeExamRedirect('/student/dashboard')).toBe('/student/exam-session');
  });
});

describe('desktop shell camera violation bridge', () => {
  it('subscribes to native camera violations and passes the payload through', async () => {
    const unsubscribe = vi.fn();
    let listener = null;
    window.examShell = {
      isShell: true,
      platform: 'win32',
      version: '0.1.0',
      onViolation: vi.fn((handler) => {
        listener = handler;
        return unsubscribe;
      })
    };

    const { onExamShellViolation } = await import('./examShell');
    const handler = vi.fn();
    const off = onExamShellViolation(handler);
    expect(window.examShell.onViolation).toHaveBeenCalledTimes(1);
    listener({ type: 'camera_phone', detail: 'Phone detected in the camera frame.' });
    expect(handler).toHaveBeenCalledWith({
      type: 'camera_phone',
      detail: 'Phone detected in the camera frame.'
    });
    off();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('is a harmless no-op without the native violation channel', async () => {
    window.examShell = { isShell: true, platform: 'win32', version: '0.1.0' };

    const { onExamShellViolation } = await import('./examShell');
    expect(typeof onExamShellViolation(() => {})).toBe('function');
    expect(onExamShellViolation(() => {})()).toBeUndefined();
  });
});
