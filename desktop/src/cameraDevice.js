// Chooses which camera the hidden monitor should open.
//
// Windows often lists phone-webcam drivers (DroidCam, Iriun), screen tools and
// virtual cameras alongside the built-in camera. Chromium's default device can
// be one of those: the stream opens, but it is black while the real lens never
// turns on. Rank physical cameras ahead of known virtual ones, keeping the OS
// order inside each group so multi-camera PCs still pick their first camera.

const VIRTUAL_CAMERA_PATTERN =
  /droidcam|iriun|epoccam|ivcam|manycam|snap camera|obs virtual|obs-camera|xsplit|camo|nvidia broadcast|virtual camera|e2esoft|youcam|screen ?capture/i;

function deviceLabel(device) {
  return device && typeof device.label === 'string' ? device.label.trim() : '';
}

function isVirtualCamera(deviceOrLabel) {
  const label = typeof deviceOrLabel === 'string' ? deviceOrLabel.trim() : deviceLabel(deviceOrLabel);
  return VIRTUAL_CAMERA_PATTERN.test(label);
}

function rankVideoDevices(devices) {
  const list = Array.isArray(devices) ? devices.filter((device) => device && typeof device === 'object') : [];
  const physical = [];
  const virtual = [];
  for (const device of list) {
    if (isVirtualCamera(device)) virtual.push(device);
    else physical.push(device);
  }
  return [...physical, ...virtual];
}

module.exports = { isVirtualCamera, rankVideoDevices };
