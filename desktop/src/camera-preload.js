// Hidden camera monitor for the exam shell.
//
// Runs in a dedicated window with no visible UI. It keeps the camera stream
// local, runs the bundled COCO-SSD model several times a second, and only
// sends a still image when a `cell phone` is detected with confidence (one very
// clear frame, or two hits inside a short window).
// It also watches the frame quality so a covered, blocked, frozen or
// disconnected camera is reported instead of silently leaving the sitting
// unmonitored.
//
// The main process performs the upload, so the student's page never sees the
// stream or the token.
//
// The model is bundled (desktop/models) and served through the `exam-model://`
// protocol, so this works on a lab network with no internet access.

const { ipcRenderer } = require('electron');

function readArgument(prefix) {
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

// The probe runs before a paper opens and only needs a camera stream; skip the
// detector bundles so the check is fast and cannot fail on model loading.
const PROBE_MODE = readArgument('--exam-camera-probe=') === '1';
let tf = null;
let cocoSsd = null;
if (!PROBE_MODE) {
  tf = require('@tensorflow/tfjs-core');
  // Register both backends. WebGL is used when the renderer has it; CPU is the
  // fallback for a machine with WebGL disabled by group policy.
  require('@tensorflow/tfjs-backend-cpu');
  try {
    require('@tensorflow/tfjs-backend-webgl');
  } catch {
    /* CPU backend remains available */
  }
  cocoSsd = require('@tensorflow-models/coco-ssd');
}
const { createPhoneWatch, findPhone } = require('./phone');
const { summarizePixels, classifyFrame, createCoverWatch } = require('./cameraQuality');
const { rankVideoDevices } = require('./cameraDevice');
const { computeEvidenceCrop, mapCropBBox } = require('./cameraEvidence');

const MODEL_URL = 'exam-model://model/ssdlite_mobilenet_v2/model.json';
// Inference is fast on WebGL (~45ms on a normal lab PC) and still usable on
// the CPU fallback. Target several inference frames per second and schedule the
// next tick from the start time so inference time does not add to the interval.
const FRAME_INTERVAL_MS = 150;
const COVERAGE_INTERVAL_MS = 400;
const REACQUIRE_INTERVAL_MS = 15000;
const FROZEN_AFTER_MS = 8000;
const MIN_COVERED_MS = 1500;
const REPEAT_COVERED_MS = 60000;
const MIN_SCORE = 0.3;
const DETECT_MIN_SCORE = 0.25;
const FAST_SCORE = 0.85;
const CONFIRMATIONS = 2;
const COOLDOWN_MS = 12000;
const CAPTURE_WIDTH = 640;
const CAPTURE_HEIGHT = 480;
const SAMPLE_WIDTH = 64;
const SAMPLE_HEIGHT = 48;
// When the full frame has no phone, scan one overlapping zoomed crop per tick.
// A phone held at arm's length is small in a 640x480 frame and the detector
// can miss it; the crop gives the object about twice as many pixels.
const CROP_WIDTH = 320;
const CROP_HEIGHT = 240;
const ZOOM_REGIONS = [
  { x: 0, y: 0, w: 0.6, h: 0.6 },
  { x: 0.4, y: 0, w: 0.6, h: 0.6 },
  { x: 0, y: 0.4, w: 0.6, h: 0.6 },
  { x: 0.4, y: 0.4, w: 0.6, h: 0.6 }
];

// Set by the main process from the protected configuration. Defaults stay on
// for older callers and direct tests.
const PHONE_DETECTION = readArgument('--exam-camera-phone=') !== '0';
const COVER_DETECTION = readArgument('--exam-camera-cover=') !== '0';

let stopped = false;
let stream = null;
let selectedDeviceId = '';
let video = null;
let canvas = null;
let sampleCanvas = null;
let sampleCtx = null;
let cropCanvas = null;
let cropCtx = null;
let zoomIndex = 0;
let model = null;
let phoneWatch = null;
let detectTimer = null;
let coverageTimer = null;
let unavailableSent = false;
let acquiring = false;
let nextAcquireAt = 0;
let lastVideoTime = -1;
let lastProgressAt = 0;
let coverWatch = createCoverWatch({
  minCoveredMs: MIN_COVERED_MS,
  repeatMs: REPEAT_COVERED_MS
});

function send(channel, payload) {
  try {
    ipcRenderer.send(channel, payload);
  } catch {
    /* main process is going away */
  }
}

function reportUnavailable(reason) {
  if (unavailableSent) return;
  unavailableSent = true;
  send('exam-camera:unavailable', String(reason || 'camera-unavailable').slice(0, 120));
}

function stopStream() {
  if (!stream) return;
  const current = stream;
  stream = null;
  try {
    current.getTracks().forEach((track) => track.stop());
  } catch {
    /* already stopped */
  }
}

function shutdown() {
  stopped = true;
  if (detectTimer) {
    clearTimeout(detectTimer);
    detectTimer = null;
  }
  if (coverageTimer) {
    clearInterval(coverageTimer);
    coverageTimer = null;
  }
  stopStream();
}

ipcRenderer.on('exam-camera:stop', shutdown);

function whenDomReady() {
  if (document.readyState === 'loading') {
    return new Promise((resolve) => {
      document.addEventListener('DOMContentLoaded', resolve, { once: true });
    });
  }
  return Promise.resolve();
}

async function selectBackend() {
  try {
    const webgl = await tf.setBackend('webgl');
    if (webgl) {
      await tf.ready();
      if (tf.getBackend() === 'webgl') return 'webgl';
    }
  } catch {
    /* driver/policy refused WebGL; fall through to CPU */
  }
  await tf.setBackend('cpu');
  await tf.ready();
  return tf.getBackend();
}

async function loadPhoneModel() {
  await selectBackend();
  return cocoSsd.load({ base: 'lite_mobilenet_v2', modelUrl: MODEL_URL });
}

function createMediaElements() {
  video = document.createElement('video');
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.style.display = 'none';

  canvas = document.createElement('canvas');
  canvas.width = CAPTURE_WIDTH;
  canvas.height = CAPTURE_HEIGHT;
  canvas.style.display = 'none';

  // A tiny second canvas is sampled for cover/tamper detection. Drawing and
  // reading 64x48 several times a second is cheap even on a lab PC.
  sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = SAMPLE_WIDTH;
  sampleCanvas.height = SAMPLE_HEIGHT;
  sampleCanvas.style.display = 'none';
  sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

  cropCanvas = document.createElement('canvas');
  cropCanvas.width = CROP_WIDTH;
  cropCanvas.height = CROP_HEIGHT;
  cropCanvas.style.display = 'none';
  cropCtx = cropCanvas.getContext('2d');

  const host = document.body || document.documentElement;
  host.appendChild(video);
  host.appendChild(canvas);
  host.appendChild(sampleCanvas);
  host.appendChild(cropCanvas);
}

function captureStill(bbox) {
  const sourceWidth = video.videoWidth || CAPTURE_WIDTH;
  const sourceHeight = video.videoHeight || CAPTURE_HEIGHT;
  const width = CAPTURE_WIDTH;
  const height = CAPTURE_HEIGHT;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return '';

  // Frame the evidence photo on the detected phone with surrounding context.
  // Without a usable box, or if a driver refuses the sub-rect draw, keep the
  // full camera frame so a detection is never lost.
  const crop = computeEvidenceCrop(bbox, sourceWidth, sourceHeight, width / height);
  try {
    context.drawImage(video, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
  } catch {
    try {
      context.drawImage(video, 0, 0, width, height);
    } catch {
      return '';
    }
  }

  // A visible timestamp makes the still useful on its own when it is exported
  // from the proctoring report. The authoritative time is still the server's
  // event timestamp.
  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const fontSize = Math.max(14, Math.round(width / 36));
  context.font = `${fontSize}px sans-serif`;
  const padding = 8;
  const textWidth = context.measureText(stamp).width;
  context.fillStyle = 'rgba(0, 0, 0, 0.6)';
  context.fillRect(
    width - textWidth - padding * 3,
    height - fontSize - padding * 2,
    textWidth + padding * 2,
    fontSize + padding
  );
  context.fillStyle = '#ffffff';
  context.fillText(stamp, width - textWidth - padding * 2, height - padding * 2);

  return canvas.toDataURL('image/jpeg', 0.8);
}

async function listRankedCameras() {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
    return [];
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return rankVideoDevices(
      devices.filter((device) => device.kind === 'videoinput' && device.deviceId)
    );
  } catch {
    return [];
  }
}

function openDevice(deviceId) {
  const videoConstraints = deviceId
    ? {
        deviceId: { exact: deviceId },
        width: { ideal: CAPTURE_WIDTH },
        height: { ideal: CAPTURE_HEIGHT }
      }
    : {
        width: { ideal: CAPTURE_WIDTH },
        height: { ideal: CAPTURE_HEIGHT },
        facingMode: 'user'
      };
  return navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints });
}

// A driver can exist and return a MediaStream that never delivers a frame (for
// example a phone-webcam app that is not connected). Wait for real pixels
// before accepting a device so the monitor moves on to the next camera.
async function deliversFrames(streamToCheck, timeoutMs = 3500) {
  const track = streamToCheck.getVideoTracks()[0];
  if (!track || track.readyState !== 'live') return false;
  const testVideo = document.createElement('video');
  testVideo.muted = true;
  testVideo.autoplay = true;
  testVideo.playsInline = true;
  testVideo.style.display = 'none';
  (document.body || document.documentElement).appendChild(testVideo);
  testVideo.srcObject = streamToCheck;
  const started = Date.now();
  try {
    testVideo.play().catch(() => {
      /* muted autoplay should be allowed; the loop waits for the frame */
    });
    while (Date.now() - started < timeoutMs) {
      if (testVideo.readyState >= 2 && testVideo.videoWidth > 0 && testVideo.currentTime > 0) {
        return true;
      }
      if (track.readyState !== 'live') return false;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return testVideo.readyState >= 2 && testVideo.videoWidth > 0 && testVideo.currentTime > 0;
  } finally {
    testVideo.pause();
    testVideo.srcObject = null;
    testVideo.remove();
  }
}

async function acquireStream() {
  const ranked = await listRankedCameras();
  const candidates = [];
  if (selectedDeviceId) candidates.push(selectedDeviceId);
  for (const device of ranked) {
    if (device.deviceId && !candidates.includes(device.deviceId)) {
      candidates.push(device.deviceId);
    }
  }
  // If enumeration is unavailable or empty, still ask for the default camera.
  if (candidates.length === 0) candidates.push('');

  let lastError = null;
  for (const deviceId of candidates) {
    let next;
    try {
      next = await openDevice(deviceId);
    } catch (err) {
      lastError = err;
      continue;
    }
    if (!(await deliversFrames(next))) {
      next.getTracks().forEach((track) => track.stop());
      lastError = new Error('camera-no-frames');
      continue;
    }
    selectedDeviceId = deviceId;
    return next;
  }
  throw lastError || new Error('camera-unavailable');
}

function attachStream(next) {
  stopStream();
  stream = next;
  video.srcObject = next;
  video.play().catch(() => {
    /* muted autoplay should be allowed; coverage waits for dimensions */
  });
}

async function waitForDimensions() {
  if (video.videoWidth) return;
  await new Promise((resolve) => {
    const done = () => resolve();
    video.addEventListener('loadedmetadata', done, { once: true });
    setTimeout(done, 4000);
  });
}

// Re-open the camera after a driver disable, unplug or OS privacy toggle. A
// physically covered lens keeps its track alive, so this is only for a camera
// that disappeared; it retries slowly so a PC with no camera does not spin.
async function ensureStream() {
  if (stopped || acquiring) return false;
  acquiring = true;
  try {
    // Release the old device first; a frozen or half-closed track can keep the
    // camera busy so the retry fails with NotReadableError.
    stopStream();
    const next = await acquireStream();
    if (stopped) {
      next.getTracks().forEach((track) => track.stop());
      return false;
    }
    attachStream(next);
    resetCoverWatch();
    if (phoneWatch) phoneWatch.reset();
    lastVideoTime = -1;
    lastProgressAt = Date.now();
    unavailableSent = false;
    if (PHONE_DETECTION && !detectTimer) detectTimer = setTimeout(detectTick, 50);
    return true;
  } catch {
    return false;
  } finally {
    acquiring = false;
  }
}

function reportCovered(watch, stats, now) {
  const reason = classifyFrame(stats);
  const hadIssue = !!watch.current();
  const result = watch.observe(reason, now);
  if (result.report) {
    send('exam-camera:covered', {
      reason: result.reason,
      mean: stats ? Math.round(stats.mean) : null,
      std: stats ? Math.round(stats.std * 10) / 10 : null,
      edge: stats ? Math.round(stats.edge * 10) / 10 : null
    });
    return;
  }
  // Tell the page the obstruction cleared so its warning goes away without
  // waiting for the next alert.
  if (!reason && hadIssue) send('exam-camera:clear');
}

function reportDisconnected(watch, reason, now) {
  const result = watch.observe(reason, now);
  if (!result.report) return;
  send('exam-camera:covered', { reason: result.reason });
}

function resetCoverWatch() {
  const hadIssue = !!coverWatch.current();
  coverWatch.reset();
  if (hadIssue) send('exam-camera:clear');
}

function maybeReacquire(now) {
  if (now < nextAcquireAt) return;
  nextAcquireAt = now + REACQUIRE_INTERVAL_MS;
  void ensureStream();
}

function checkCoverage() {
  if (!COVER_DETECTION || stopped || !video) return;
  const now = Date.now();

  if (video.readyState < 2 || !video.videoWidth) {
    reportDisconnected(coverWatch, 'camera-disconnected', now);
    maybeReacquire(now);
    return;
  }

  const currentTime = video.currentTime;
  if (currentTime !== lastVideoTime) {
    lastVideoTime = currentTime;
    lastProgressAt = now;
  } else if (lastProgressAt && now - lastProgressAt > FROZEN_AFTER_MS) {
    reportDisconnected(coverWatch, 'camera-frozen', now);
    maybeReacquire(now);
    return;
  }

  if (!sampleCtx) {
    reportDisconnected(coverWatch, 'camera-disconnected', now);
    return;
  }

  try {
    sampleCtx.drawImage(video, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    const image = sampleCtx.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    const stats = summarizePixels(image.data, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    reportCovered(coverWatch, stats, now);
  } catch {
    reportDisconnected(coverWatch, 'camera-disconnected', now);
    maybeReacquire(now);
  }
}

async function detectTick() {
  detectTimer = null;
  if (!PHONE_DETECTION || stopped) return;
  const startedAt = Date.now();
  try {
    if (model && video && video.readyState >= 2 && video.videoWidth > 0) {
      let predictions = await model.detect(video, 20, DETECT_MIN_SCORE);
      if (!findPhone(predictions, MIN_SCORE) && cropCanvas && cropCtx) {
        const region = ZOOM_REGIONS[zoomIndex % ZOOM_REGIONS.length];
        zoomIndex += 1;
        const sx = Math.round(region.x * video.videoWidth);
        const sy = Math.round(region.y * video.videoHeight);
        const sw = Math.max(1, Math.min(video.videoWidth - sx, Math.round(region.w * video.videoWidth)));
        const sh = Math.max(1, Math.min(video.videoHeight - sy, Math.round(region.h * video.videoHeight)));
        cropCtx.drawImage(video, sx, sy, sw, sh, 0, 0, cropCanvas.width, cropCanvas.height);
        const cropped = await model.detect(cropCanvas, 20, DETECT_MIN_SCORE);
        const cropRect = { x: sx, y: sy, width: sw, height: sh };
        predictions = Array.isArray(cropped)
          ? cropped.map((item) => {
              if (!item || typeof item !== 'object') return item;
              const bbox = mapCropBBox(item.bbox, cropRect, cropCanvas.width, cropCanvas.height);
              return { ...item, bbox };
            })
          : [];
      }
      const hit = phoneWatch.observe(predictions, Date.now());
      if (hit.trigger) {
        const dataUrl = captureStill(hit.bbox);
        if (dataUrl) {
          send('exam-camera:phone', {
            dataUrl,
            score: hit.score,
            labels: ['cell phone']
          });
        }
      }
    }
  } catch {
    // A transient decode/back-end error must not stop the monitor. The next
    // frame tries again; a fatal model error already reported above.
  }
  if (!stopped) {
    const elapsed = Date.now() - startedAt;
    detectTimer = setTimeout(detectTick, Math.max(25, FRAME_INTERVAL_MS - elapsed));
  }
}

// One-shot camera check before a proctored exam opens. It requests the real
// camera stream through the same permission path as the monitor, then releases
// it immediately. Missing hardware and OS/browser permission denials surface
// here instead of leaving the student in an exam with no camera.
async function probe() {
  await whenDomReady();
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    send('exam-camera:probe-result', { ok: false, reason: 'unsupported' });
    return;
  }
  try {
    const stream = await acquireStream();
    const track = stream.getVideoTracks()[0];
    const label = track && typeof track.label === 'string' ? track.label : '';
    stream.getTracks().forEach((item) => item.stop());
    send('exam-camera:probe-result', { ok: true, label: label.slice(0, 120) });
  } catch (err) {
    send('exam-camera:probe-result', {
      ok: false,
      reason: String((err && err.name) || 'unavailable').slice(0, 80)
    });
  }
}

async function start() {
  await whenDomReady();
  if (stopped) return;
  if (!PHONE_DETECTION && !COVER_DETECTION) {
    shutdown();
    return;
  }

  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    reportUnavailable('camera:unsupported');
    return;
  }

  createMediaElements();

  // Start loading the detector alongside the camera stream. The bundled model
  // takes several seconds to compile its WebGL graph; cover detection does not
  // wait for it, so a covered lens is reported within ~2 seconds instead of
  // waiting for the phone detector to finish loading.
  let phoneModelPromise = null;
  if (PHONE_DETECTION) {
    phoneModelPromise = loadPhoneModel();
    phoneModelPromise.catch(() => {
      /* handled below after the stream is open */
    });
  }

  let first;
  try {
    first = await acquireStream();
  } catch (err) {
    reportUnavailable(`camera:${(err && err.name) || 'unavailable'}`);
    return;
  }
  if (stopped) {
    first.getTracks().forEach((track) => track.stop());
    return;
  }

  attachStream(first);
  await waitForDimensions();
  if (stopped) {
    stopStream();
    return;
  }

  if (COVER_DETECTION) {
    coverWatch = createCoverWatch({
      minCoveredMs: MIN_COVERED_MS,
      repeatMs: REPEAT_COVERED_MS
    });
    lastVideoTime = -1;
    lastProgressAt = Date.now();
    coverageTimer = setInterval(checkCoverage, COVERAGE_INTERVAL_MS);
    checkCoverage();
  }

  if (PHONE_DETECTION) {
    try {
      model = await phoneModelPromise;
    } catch (err) {
      reportUnavailable(`model:${String((err && err.message) || err).slice(0, 90)}`);
      if (coverageTimer) {
        clearInterval(coverageTimer);
        coverageTimer = null;
      }
      stopStream();
      return;
    }
    if (stopped) {
      stopStream();
      return;
    }
    phoneWatch = createPhoneWatch({
      minScore: MIN_SCORE,
      confirmations: CONFIRMATIONS,
      cooldownMs: COOLDOWN_MS,
      fastScore: FAST_SCORE
    });
    detectTimer = setTimeout(detectTick, 50);
  }
}

if (PROBE_MODE) {
  probe().catch((err) => {
    send('exam-camera:probe-result', {
      ok: false,
      reason: String((err && err.message) || err || 'probe-failed').slice(0, 80)
    });
  });
} else {
  start().catch((err) => {
    reportUnavailable(`start:${String((err && err.message) || err).slice(0, 90)}`);
    stopStream();
  });
}
