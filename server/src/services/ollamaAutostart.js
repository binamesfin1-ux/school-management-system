// ---------------------------------------------------------------------------
// Best-effort local BnexusAI (Ollama) bootstrap.
//
// The platform falls back to a local Ollama daemon when a school has not
// configured its own provider. On a teacher's machine the daemon is often
// installed but simply not running, which made every AI feature look broken
// until someone opened a terminal. This helper starts it when it can:
//
//   * only for a loopback endpoint (never for a remote Ollama server),
//   * only when the port is not already listening,
//   * at most once a minute after a failed attempt, and
//   * never when OLLAMA_AUTOSTART is false/0/off/no.
//
// Starting it is deliberately fire-and-forget: failure is reported to the
// caller and the normal "unavailable" message still applies.
// ---------------------------------------------------------------------------

const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const DEFAULT_BASE_URL = 'http://localhost:11434';
const RETRY_MS = Number(process.env.OLLAMA_AUTOSTART_RETRY_MS || 60 * 1000);
const START_TIMEOUT_MS = Number(process.env.OLLAMA_AUTOSTART_TIMEOUT_MS || 6000);
const PORT_TIMEOUT_MS = 800;

let inflight = null;
let lastAttemptAt = 0;
let lastResult = null;

function autostartEnabled() {
  const raw = String(process.env.OLLAMA_AUTOSTART ?? '').trim().toLowerCase();
  return raw !== 'false' && raw !== '0' && raw !== 'off' && raw !== 'no';
}

function parseBaseUrl(value) {
  try {
    const url = new URL(String(value || DEFAULT_BASE_URL));
    const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
    return { host: url.hostname.replace(/^\[|\]$/g, ''), port };
  } catch {
    return null;
  }
}

function isLocalHost(host) {
  return ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(String(host || '').toLowerCase());
}

function connectHost(host) {
  // A server bound to 0.0.0.0 is reachable on loopback.
  return host === '0.0.0.0' ? '127.0.0.1' : host;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPortOpen(host, port, timeout = PORT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function candidateCommands() {
  const candidates = [{ command: 'ollama', args: ['serve'] }];

  if (process.platform === 'win32') {
    const bases = [
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Ollama'),
      process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Ollama')
    ].filter(Boolean);
    for (const base of bases) {
      candidates.push({ command: path.join(base, 'ollama.exe'), args: ['serve'] });
    }
    // The desktop installer's tray application also brings the daemon up when
    // the CLI binary is missing from the service account's PATH.
    if (process.env.LOCALAPPDATA) {
      candidates.push({
        command: path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama app.exe'),
        args: []
      });
    }
  } else if (process.platform === 'darwin') {
    candidates.push({ command: '/Applications/Ollama.app/Contents/Resources/ollama', args: ['serve'] });
    candidates.push({ command: '/usr/local/bin/ollama', args: ['serve'] });
  } else {
    candidates.push({ command: '/usr/local/bin/ollama', args: ['serve'] });
    candidates.push({ command: '/usr/bin/ollama', args: ['serve'] });
  }

  const seen = new Set();
  return candidates.filter((candidate) => {
    if (seen.has(candidate.command)) return false;
    seen.add(candidate.command);
    // A bare command is resolved through PATH by spawn; only skip absolute
    // paths that clearly do not exist, so we do not wait on a doomed spawn.
    if (path.isAbsolute(candidate.command) && !fs.existsSync(candidate.command)) return false;
    return true;
  });
}

function launch(command, args, env) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env
      });
    } catch (err) {
      reject(err);
      return;
    }

    let settled = false;
    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      // Detach so the daemon survives this server and does not keep it alive.
      child.unref();
      resolve(child);
    });
  });
}

async function waitForPort(host, port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (await isPortOpen(host, port)) return true;
    await delay(400);
  } while (Date.now() < deadline);
  return false;
}

async function attemptStart(host, port) {
  // A daemon started by `ollama serve` binds its default port unless told
  // otherwise. Mirror the configured endpoint so a custom OLLAMA_BASE_URL port
  // does not start a daemon nobody is listening to. This process is started for
  // the app, so the app's endpoint wins over an unrelated OLLAMA_HOST.
  const env = {
    ...process.env,
    OLLAMA_HOST: host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
  };

  for (const candidate of candidateCommands()) {
    try {
      await launch(candidate.command, candidate.args, env);
      // One successful spawn is enough. Give that daemon the full timeout
      // instead of launching a second copy while the first is still booting.
      return await waitForPort(host, port, START_TIMEOUT_MS);
    } catch {
      // Not installed at this path, or the spawn was refused. Try the next one.
    }
  }
  return false;
}

// Returns { attempted, started, alreadyRunning, reason }. It never rejects:
// callers always keep their normal health-check path.
async function ensureOllamaRunning({ baseUrl = DEFAULT_BASE_URL } = {}) {
  if (!autostartEnabled()) {
    return { attempted: false, started: false, alreadyRunning: false, reason: 'disabled' };
  }

  const target = parseBaseUrl(baseUrl);
  if (!target || !isLocalHost(target.host)) {
    return { attempted: false, started: false, alreadyRunning: false, reason: 'remote' };
  }

  const host = connectHost(target.host);
  if (await isPortOpen(host, target.port)) {
    return { attempted: false, started: false, alreadyRunning: true, reason: 'running' };
  }

  if (inflight) return inflight;

  if (lastResult && !lastResult.started && Date.now() - lastAttemptAt < RETRY_MS) {
    return { ...lastResult, reason: 'throttled' };
  }

  inflight = (async () => {
    const started = await attemptStart(host, target.port);
    lastAttemptAt = Date.now();
    lastResult = { attempted: true, started, alreadyRunning: false, reason: started ? 'started' : 'failed' };
    return lastResult;
  })();

  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}

module.exports = {
  ensureOllamaRunning,
  parseBaseUrl,
  isLocalHost,
  autostartEnabled
};
