const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeArgs, combineObservations, TOOL_HINTS } = require('../src/services/bnexusAgent');
const { availableTools, makeResult } = require('../src/services/bnexusTools');

// The agent only ever hands a tool a whitelisted arg set. These tests pin that
// contract: model output must not be able to smuggle arbitrary fields into a query.

test('sanitizeArgs keeps only known keys', () => {
  const out = sanitizeArgs({ grade: 10, section: 'a', evil: 'x', status: 'active' });
  assert.deepEqual(out, { grade: 10, section: 'A', status: 'active' });
});

test('sanitizeArgs coerces and bounds values', () => {
  assert.equal(sanitizeArgs({ grade: '7' }).grade, 7);
  assert.equal(sanitizeArgs({ grade: 99 }).grade, undefined);
  assert.equal(sanitizeArgs({ grade: 'abc' }).grade, undefined);
  assert.equal(sanitizeArgs({ section: 'ab' }).section, undefined);
  assert.equal(sanitizeArgs({ status: 'hacked' }).status, undefined);
  assert.equal(sanitizeArgs({ q: '  Ada  ' }).q, 'Ada');
  assert.equal(sanitizeArgs({ q: 'x'.repeat(200) }).q.length, 80);
});

test('sanitizeArgs tolerates non-objects', () => {
  assert.deepEqual(sanitizeArgs(null), {});
  assert.deepEqual(sanitizeArgs('nope'), {});
  assert.deepEqual(sanitizeArgs([1, 2, 3]), {});
});

test('combineObservations merges summaries, blocks and affected counts', () => {
  const obs = [
    { tool: 'a', result: { summary: 'first', affected: 2, blocks: [{ type: 'stats' }] } },
    { tool: 'b', result: { summary: 'second', affected: 3, blocks: [{ type: 'table' }] } }
  ];
  const combined = combineObservations(obs);
  assert.deepEqual(combined.toolsRun, ['a', 'b']);
  assert.equal(combined.affected, 5);
  assert.equal(combined.blocks.length, 2);
  assert.match(combined.summary, /\[a\]\nfirst/);
  assert.match(combined.summary, /\[b\]\nsecond/);
});

test('every tool a role can use has an agent hint', () => {
  const roles = ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'admin', 'director'];
  for (const role of roles) {
    for (const t of availableTools({ role })) {
      assert.ok(TOOL_HINTS[t.tool], `missing TOOL_HINTS entry for ${t.tool} (role ${role})`);
    }
  }
});

// makeResult is re-exported; a smoke check that the tool layer still loads cleanly.
test('tool layer loads and produces result envelopes', () => {
  const r = makeResult({ tool: 'x', summary: 'ok' });
  assert.equal(r.ok, true);
  assert.equal(r.tool, 'x');
});
