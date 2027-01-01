const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { isVirtualCamera, rankVideoDevices } = require('../src/cameraDevice');

describe('camera device ranking', () => {
  test('recognises phone, screen and virtual cameras by label', () => {
    assert.equal(isVirtualCamera('DroidCam Video'), true);
    assert.equal(isVirtualCamera('Bina (Windows Virtual Camera)'), true);
    assert.equal(isVirtualCamera('OBS Virtual Camera'), true);
    assert.equal(isVirtualCamera('HD User Facing (0408:a094)'), false);
    assert.equal(isVirtualCamera('Integrated Webcam'), false);
  });

  test('puts physical cameras before virtual ones and keeps their order', () => {
    const devices = [
      { deviceId: 'droid', label: 'DroidCam Video' },
      { deviceId: 'front', label: 'HD User Facing (0408:a094)' },
      { deviceId: 'bina', label: 'Bina (Windows Virtual Camera)' },
      { deviceId: 'usb', label: 'Logitech C920' }
    ];
    assert.deepEqual(
      rankVideoDevices(devices).map((device) => device.deviceId),
      ['front', 'usb', 'droid', 'bina']
    );
  });

  test('falls back to virtual cameras when no physical one is attached', () => {
    const devices = [
      { deviceId: 'droid', label: 'DroidCam Video' },
      { deviceId: 'bina', label: 'Bina (Windows Virtual Camera)' }
    ];
    assert.deepEqual(
      rankVideoDevices(devices).map((device) => device.deviceId),
      ['droid', 'bina']
    );
  });

  test('handles empty and malformed input', () => {
    assert.deepEqual(rankVideoDevices([]), []);
    assert.deepEqual(rankVideoDevices(null), []);
    assert.deepEqual(rankVideoDevices([null, 'x', { deviceId: 'a', label: 'Webcam' }]).length, 1);
  });
});
