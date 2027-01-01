const fs = require('fs');
const path = require('path');

const CLIENT = path.resolve(__dirname, '..', 'client', 'src');
const SERVER = path.resolve(__dirname, '..', 'server', 'src');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(jsx?|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

// ---- server routes ----
const indexJs = fs.readFileSync(path.join(SERVER, 'index.js'), 'utf8');
// Route files are wired up as `const xRoutes = require('./routes/foo')`, so read
// the require paths instead of guessing them from the variable name (guessing
// got examRoutes -> exams.js right by luck and practiceQuizRoutes ->
// practiceQuizzes.js wrong).
const routeFile = {};
for (const m of indexJs.matchAll(/const\s+(\w+)\s*=\s*require\(\s*['"]\.\/routes\/([\w-]+)['"]\s*\)/g)) {
  routeFile[m[1]] = path.join(SERVER, 'routes', `${m[2]}.js`);
}
// One router can be mounted more than once (studentRoutes serves both
// /api/exams and /api/student), so keep every mount instead of overwriting.
// A mount may also point at one exported router of a multi-router file
// (`reportCardRoutes.staffRouter`): the variable names the file, the property
// names the router inside it.
const mounts = [];
for (const m of indexJs.matchAll(/app\.use\('(\/[^']*)',\s*([\w]+(?:\s*\.\s*\w+)?)\s*\)/g)) {
  const [varName, local] = m[2].split('.').map(s => s.trim());
  if (/\w+Routes?$/.test(varName)) mounts.push({ varName, local: local || 'router', base: m[1] });
}
const serverRoutes = new Set(); // METHOD /full/path
for (const { varName, local, base } of mounts) {
  const file = routeFile[varName]
    || path.join(SERVER, 'routes', varName.replace(/Routes$/, '').toLowerCase() + '.js');
  if (!fs.existsSync(file)) { console.log('!! missing file for', varName, file); continue; }
  const src = fs.readFileSync(file, 'utf8');
  const decl = new RegExp(`${local}\\.(get|post|put|patch|delete)\\s*\\(\\s*'([^']*)'`, 'g');
  for (const m of src.matchAll(decl)) {
    serverRoutes.add(`${m[1].toUpperCase()} ${base}${m[2] === '/' ? '' : m[2]}`);
  }
}
for (const s of [...serverRoutes].sort()) console.log('SRV', s);
console.log('server endpoints:', serverRoutes.size);

// ---- client calls ----
const calls = new Map(); // raw template -> [file,line]
for (const f of walk(CLIENT)) {
  const src = fs.readFileSync(f, 'utf8');
  const lines = src.split('\n');
  lines.forEach((line, i) => {
    const re = /api\.(get|post|put|patch|delete)\s*\(\s*[`'"]([^`'"]*)[`'"]/g;
    let m;
    while ((m = re.exec(line))) {
      calls.set(m[1].toUpperCase() + ' ' + m[2], (calls.get(m[1].toUpperCase() + ' ' + m[2]) || []).concat(`${path.relative(CLIENT, f)}:${i + 1}`));
    }
  });
}

// Normalise a path to segments:
//   server ':examId'  -> ':'  (any parameter)
//   client '${examId}' -> '*'  (any parameter, and it may stand where the
//                               server has a literal, e.g. `${action}` vs
//                               'approve'/'reject')
function segs(raw, isClient) {
  let p = String(raw).replace(/\?.*$/, '');
  const out = p.split('/').filter(Boolean).map((s) => {
    if (s.startsWith(':')) return ':';
    if (isClient && s.includes('${')) return '*';
    return s;
  });
  if (isClient && out[0] !== 'api') out.unshift('api');
  return out;
}

function matches(client, server) {
  if (client.length !== server.length) return false;
  return client.every((c, i) => c === '*' || c === server[i] || (c === ':' && server[i] !== '*'));
}

const serverShapes = new Map(); // normalised path -> [METHOD /full/path]
for (const r of serverRoutes) {
  const [m, p] = r.split(' ');
  const s = segs(p, false).join('/');
  if (!serverShapes.has(s)) serverShapes.set(s, []);
  serverShapes.get(s).push(`${m} ${r.slice(m.length + 1)}`);
}

const serverShapeList = [...serverShapes.keys()];

function findServer(method, raw) {
  const client = segs(raw, true);
  return serverShapeList.filter(
    (s) => matches(client, s.split('/')) && serverShapes.get(s).some((r) => r.startsWith(`${method} `))
  );
}

console.log('\n=== CLIENT CALLS WITH NO MATCHING SERVER SHAPE ===');
let bad = 0;
for (const [call, where] of [...calls.entries()].sort()) {
  const [method, raw] = call.split(' ');
  if (raw.includes('${endpoint}') || /^\$\{/.test(raw)) continue; // resolved at runtime
  if (findServer(method, raw).length) continue;
  bad++;
  console.log(`  ${method} ${raw}`);
  console.log(`     at ${where.slice(0, 3).join(', ')}${where.length > 3 ? ` (+${where.length - 3})` : ''}`);
}
console.log(`\ntotal unmatched client calls: ${bad}`);

// Reverse: server endpoints nobody calls.
console.log('\n=== SERVER ENDPOINTS NEVER CALLED BY THE CLIENT ===');
const clientShapes = [...new Set([...calls.keys()].map((c) => c.split(' ')[1]).map((t) => segs(t, true).join('/')))];
for (const s of [...serverShapes.keys()].sort()) {
  const called = clientShapes.some((c) => matches(c.split('/'), s.split('/')));
  if (!called) console.log('  ' + serverShapes.get(s).join('  |  '));
}
