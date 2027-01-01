const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeBlocks } = require('../src/services/bnexusBlocks');
const { renderBlocks, sanitizeOutcome } = require('../src/services/bnexusEngine');

test('sanitizeBlocks converts breakdown objects in every renderable slot', () => {
  const clean = sanitizeBlocks([
    {
      type: 'stats',
      items: [
        { label: { text: 'Failed' }, value: { count: 4, male: 3, female: 1 } },
        { label: 'Students', value: 6 }
      ]
    },
    {
      type: 'table',
      title: { label: 'Breakdowns' },
      columns: ['Label', { count: 1 }],
      rows: [[{ count: 2, male: 1, female: 1 }, null, 42]]
    },
    {
      type: 'insight',
      lines: [{ count: 3, male: 1, female: 2 }, 'Plain line']
    },
    {
      type: 'report',
      title: 'Report',
      generatedAt: new Date('2026-01-01T00:00:00Z'),
      sections: [{
        tool: 'school_performance',
        title: 'Performance',
        summary: { count: 5, male: 2, female: 3 },
        blocks: [{
          type: 'action',
          title: 'Open',
          body: 'Ready',
          actions: [{ kind: 'link', label: { count: 6, male: 3, female: 3 }, href: '/admin/analytics-report' }]
        }]
      }]
    },
    { type: 'unknown', value: { count: 1 } },
    null
  ]);

  assert.equal(clean.length, 4);
  assert.equal(clean[0].items[0].label, 'text: Failed');
  assert.equal(clean[0].items[0].value, '4 (male 3, female 1)');
  assert.equal(clean[0].items[1].value, 6);
  assert.equal(clean[1].title, 'label: Breakdowns');
  assert.equal(clean[1].columns[1], '1');
  assert.equal(clean[1].rows[0][0], '2 (male 1, female 1)');
  assert.equal(clean[1].rows[0][2], 42);
  assert.equal(clean[2].lines[0], '3 (male 1, female 2)');
  assert.equal(clean[3].sections[0].tool, 'school_performance');
  assert.equal(clean[3].sections[0].summary, '5 (male 2, female 3)');
  assert.equal(clean[3].sections[0].blocks[0].actions[0].label, '6 (male 3, female 3)');
});

test('sanitizeOutcome guards replies, summaries and pending confirmations', () => {
  const out = sanitizeOutcome({
    reply: { count: 1, male: 1, female: 0 },
    summary: { count: 2, male: 1, female: 1 },
    blocks: [{ type: 'stats', items: [{ label: 'Failed', value: { count: 4, male: 3, female: 1 } }] }],
    pendingConfirmation: { id: 'confirm-1', summary: { count: 3, male: 0, female: 3 } },
    process: [{ step: 1 }, 'Answering…']
  });

  assert.equal(out.reply, '1 (male 1, female 0)');
  assert.equal(out.summary, '2 (male 1, female 1)');
  assert.equal(out.blocks[0].items[0].value, '4 (male 3, female 1)');
  assert.equal(out.pendingConfirmation.summary, '3 (male 0, female 3)');
  assert.deepEqual(out.process, ['step: 1', 'Answering…']);
});

test('renderBlocks prints object values as readable data, never [object Object]', () => {
  const text = renderBlocks([
    { type: 'stats', items: [{ label: 'Failed', value: { count: 4, male: 3, female: 1 } }] },
    { type: 'table', title: 'Breakdown by group', columns: ['Group', 'Count'], rows: [['Boys', { count: 2, male: 2, female: 0 }]] },
    { type: 'insight', title: 'Note', lines: [{ count: 1, male: 1, female: 0 }] }
  ]);

  assert.match(text, /Failed: 4 \(male 3, female 1\)/);
  assert.match(text, /Boys \| 2 \(male 2, female 0\)/);
  assert.doesNotMatch(text, /\[object Object\]/);
});
