const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');
const { StudentCard, Student } = require('../src/models');
const { makeCardCode, verifyCardCode } = require('../src/utils/cardCode');

let ctx;
let schoolId;
let registrar;
let teacher;

// A week, in milliseconds.
const WEEK = 7 * 24 * 60 * 60 * 1000;

before(async () => {
  ctx = await startServer();
  baseUrl = ctx.baseUrl;
  schoolId = ctx.seeded.schoolId;
  registrar = await login('registrar', { schoolId });
  teacher = await login('teacher', { schoolId });

  // Two students of our own so the lifecycle tests never depend on the shared
  // fixtures another test file has restructured mid-run.
  await Student.create([
    { schoolId, studentId: 'CRD1001', firstName: 'Card', lastName: 'One', grade: 11, section: 'A' },
    { schoolId, studentId: 'CRD1002', firstName: 'Card', lastName: 'Two', grade: 11, section: 'A' }
  ]);
});

after(async () => {
  await closeServer();
});

function cardOf(rosterRes, studentId) {
  return (rosterRes.data.cards || []).find((r) => r.studentId === studentId);
}

test('issue creates a signed active card and refuses a second one', async () => {
  const res = await request('POST', '/api/cards/students/CRD1001/issue', {
    cookie: registrar.cookie,
    body: { reason: 'First card' }
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const card = res.data.card;
  assert.equal(card.status, 'active');
  assert.equal(card.kind, 'original');
  assert.ok(card.expiresAt, 'a default validity window is set');
  assert.equal(card.history.length, 1);
  assert.equal(card.history[0].event, 'issued');
  assert.equal(card.history[0].by, 'Test Registrar');

  // The token is signed and single-purpose: it verifies under this school and
  // contains no personal data.
  assert.equal(verifyCardCode(card.cardCode, schoolId).ok, true);
  assert.equal(verifyCardCode(card.cardCode, 'some-other-school').ok, false);
  assert.ok(!card.cardCode.includes('Card') && !card.cardCode.includes('One'), 'code carries no name data');

  const again = await request('POST', '/api/cards/students/CRD1001/issue', {
    cookie: registrar.cookie, body: { reason: 'Oops' }
  });
  assert.equal(again.status, 409, JSON.stringify(again.data));
});

test('the roster joins each student with its current card or none', async () => {
  const res = await request('GET', '/api/cards/roster?grade=11&section=A', { cookie: registrar.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));

  const rOne = cardOf(res, 'CRD1001');
  assert.ok(rOne, 'CRD1001 appears in the roster');
  assert.equal(rOne.card.status, 'active');
  assert.ok(rOne.qr, 'an SVG QR is rendered for the printable set');

  const rTwo = cardOf(res, 'CRD1002');
  assert.ok(rTwo, 'CRD1002 appears in the roster');
  assert.equal(rTwo.card, null, 'a student without a card has none attached');

  const onlyNoCard = await request('GET', '/api/cards/roster?grade=11&section=A&withStatus=no-card', { cookie: registrar.cookie });
  assert.ok(cardOf(onlyNoCard, 'CRD1002'), 'the no-card filter keeps CRD1002');
  assert.equal(cardOf(onlyNoCard, 'CRD1001'), undefined, 'the no-card filter drops the issued card');
});

test('card operations are gated behind the cards.* permissions', async () => {
  const roster = await request('GET', '/api/cards/roster?grade=11', { cookie: teacher.cookie });
  assert.equal(roster.status, 403, 'ID cards belong to the registrar; a teacher cannot read the roster');

  const issue = await request('POST', '/api/cards/students/CRD1002/issue', {
    cookie: teacher.cookie, body: { reason: 'Nope' }
  });
  assert.equal(issue.status, 403, 'a teacher cannot issue a card');

  const renew = await request('POST', '/api/cards/students/CRD1001/renew', {
    cookie: teacher.cookie, body: {}
  });
  assert.equal(renew.status, 403, 'a teacher cannot renew a card');

  const replace = await request('POST', '/api/cards/cards/x/replace', {
    cookie: teacher.cookie, body: { reason: 'Nope' }
  });
  assert.equal(replace.status, 403, 'a teacher cannot replace a card');

  const revoke = await request('POST', '/api/cards/cards/x/revoke', {
    cookie: teacher.cookie, body: { reason: 'Nope' }
  });
  assert.equal(revoke.status, 403, 'a teacher cannot revoke a card');
});

test('renew extends the same card instead of minting a new one', async () => {
  const rosterBefore = await request('GET', '/api/cards/roster?grade=11&section=A', { cookie: registrar.cookie });
  const beforeCard = cardOf(rosterBefore, 'CRD1001').card;
  assert.ok(beforeCard.expiresAt);

  const res = await request('POST', '/api/cards/students/CRD1001/renew', {
    cookie: registrar.cookie,
    body: { expiresAt: new Date(Date.now() + 400 * WEEK).toISOString().slice(0, 10), reason: 'Transferred to next academic year' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.card._id, beforeCard._id, 'renewal keeps the same card row');
  assert.equal(res.data.card.kind, 'renewal');
  assert.ok(new Date(res.data.card.expiresAt) > new Date(beforeCard.expiresAt));
  assert.equal(res.data.card.history.length, beforeCard.history.length + 1);
  assert.equal(res.data.card.history.at(-1).event, 'renewed');
});

test('replace retires the old card and prints a fresh one', async () => {
  const rosterBefore = await request('GET', '/api/cards/roster?grade=11&section=A', { cookie: registrar.cookie });
  const current = cardOf(rosterBefore, 'CRD1001').card;
  assert.ok(current);

  const res = await request('POST', `/api/cards/cards/${current._id}/replace`, {
    cookie: registrar.cookie, body: { reason: 'Card lost, replace please' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const next = res.data.card;
  assert.equal(next.status, 'active');
  assert.equal(next.kind, 'replacement');
  assert.equal(next.previousCode, current.cardCode, 'the replacement remembers its predecessor');

  const history = await request('GET', '/api/cards/students/CRD1001/cards', { cookie: registrar.cookie });
  assert.equal(history.status, 200, JSON.stringify(history.data));
  assert.equal(history.data.cards.length, 2, 'two physical cards are on record');

  const oldRow = history.data.cards.find((c) => c.cardCode === current.cardCode);
  assert.equal(oldRow.status, 'revoked', 'the retired card is revoked');
  assert.equal(oldRow.history.at(-1).event, 'replaced');

  const checkOld = await request('POST', '/api/cards/verify', {
    cookie: registrar.cookie, body: { code: current.cardCode }
  });
  assert.equal(checkOld.data.valid, false, 'the old code stops resolving: ' + JSON.stringify(checkOld.data));
});

test('revoke requires a reason and stops the card permanently', async () => {
  const history = await request('GET', '/api/cards/students/CRD1001/cards', { cookie: registrar.cookie });
  const current = history.data.cards[0];
  assert.equal(current.status, 'active');

  const noReason = await request('POST', `/api/cards/cards/${current._id}/revoke`, {
    cookie: registrar.cookie, body: { reason: ' ' }
  });
  assert.equal(noReason.status, 400, 'a blank reason is refused');

  const res = await request('POST', `/api/cards/cards/${current._id}/revoke`, {
    cookie: registrar.cookie, body: { reason: 'Graduated from the school' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.card.status, 'revoked');

  const check = await request('POST', '/api/cards/verify', {
    cookie: registrar.cookie, body: { code: current.cardCode }
  });
  assert.deepEqual(check.data, { valid: false, reason: 'revoked' });

  const again = await request('POST', `/api/cards/cards/${current._id}/revoke`, {
    cookie: registrar.cookie, body: { reason: 'Double revoke' }
  });
  assert.equal(again.status, 400, 'an already revoked card cannot be revoked twice');
});

test('verify accepts an issued code and rejects tampered or expired ones', async () => {
  const history = await request('GET', '/api/cards/students/CRD1001/cards', { cookie: registrar.cookie });
  const revoked = history.data.cards[0];
  assert.equal(revoked.status, 'revoked');

  // Re-issue so CRD1001 has a live card to verify.
  const issued = await request('POST', '/api/cards/students/CRD1001/issue', {
    cookie: registrar.cookie, body: { reason: 'Fresh card for verification' }
  });
  assert.equal(issued.status, 201, JSON.stringify(issued.data));
  const code = issued.data.card.cardCode;

  const ok = await request('POST', '/api/cards/verify', {
    cookie: registrar.cookie, body: { code }
  });
  assert.equal(ok.data.valid, true, JSON.stringify(ok.data));
  assert.equal(ok.data.student.studentId, 'CRD1001');
  assert.equal(ok.data.student.name, 'Card One');

  // Tamper with the first signature character: every bit of it is significant,
  // so this always changes the code (unlike the final character, which only
  // carries four significant bits of an 8-byte signature).
  const sigAt = code.lastIndexOf('.') + 1;
  const sig = code.slice(sigAt);
  const flippedFirst = `${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`;
  const tampered = await request('POST', '/api/cards/verify', {
    cookie: registrar.cookie, body: { code: `${code.slice(0, sigAt)}${flippedFirst}` }
  });
  assert.deepEqual(tampered.data, { valid: false, reason: 'invalid' }, 'a single-character change is rejected by the signature');

  // The padding bits in the last character count too: the verifier compares
  // the encoded signature, so even a swap that decodes to the same bytes fails.
  const tamperedLast = await request('POST', '/api/cards/verify', {
    cookie: registrar.cookie, body: { code: `${code.slice(0, -1)}${code.endsWith('A') ? 'B' : 'A'}` }
  });
  assert.deepEqual(tamperedLast.data, { valid: false, reason: 'invalid' }, 'changing the final signature character is rejected');

  // A card whose window has lapsed reads as expired even if nobody ran a
  // transition -- insert one straight into the collections for the second
  // student.
  const past = new Date(Date.now() - WEEK);
  const expiredCard = await StudentCard.create({
    schoolId: schoolId,
    studentId: 'CRD1002',
    cardCode: makeCardCode(schoolId, 'CRD1002', past),
    status: 'active',
    kind: 'original',
    issuedAt: new Date(Date.now() - 2 * WEEK),
    expiresAt: past,
    issuedBy: 'Test Registrar',
    reason: 'Expired test card',
    history: [{ event: 'issued', at: new Date(Date.now() - 2 * WEEK), by: 'Test Registrar', reason: 'Expired test card' }]
  });

  const expired = await request('POST', '/api/cards/verify', {
    cookie: registrar.cookie, body: { code: expiredCard.cardCode }
  });
  assert.deepEqual(expired.data, { valid: false, reason: 'expired' }, JSON.stringify(expired.data));
});

test('the printed QR carries the student ID and verifies by it', async () => {
  // The QR payload is the student's ID number, so a scan resolves directly
  // without going through the signed token.
  const byId = await request('POST', '/api/cards/verify', {
    cookie: registrar.cookie, body: { code: 'CRD1001' }
  });
  assert.equal(byId.data.valid, true, JSON.stringify(byId.data));
  assert.equal(byId.data.student.studentId, 'CRD1001');

  // Typed IDs are case-insensitive; an unknown ID is rejected as unknown.
  const lower = await request('POST', '/api/cards/verify', {
    cookie: registrar.cookie, body: { code: 'crd1001' }
  });
  assert.equal(lower.data.valid, true, JSON.stringify(lower.data));

  const stranger = await request('POST', '/api/cards/verify', {
    cookie: registrar.cookie, body: { code: 'NOPE9999' }
  });
  assert.deepEqual(stranger.data, { valid: false, reason: 'unknown' });
});

test('a student can fetch their own printable card sheet', async () => {
  const student = await login('student', { schoolId });

  const res = await request('GET', '/api/cards/me', { cookie: student.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(res.data.schoolName, 'the sheet names the school');
  assert.equal(res.data.student.studentId, 'STU1001');
  assert.ok(res.data.qr, 'the QR svg is returned for the printout');
  assert.equal(res.data.card, null, 'read-only: it never mints a card');

  const stranger = await request('GET', '/api/cards/me', { cookie: registrar.cookie });
  assert.equal(stranger.status, 401, 'a staff session cannot read a student sheet');
});

test('card history is listed newest first with the full trail', async () => {
  const res = await request('GET', '/api/cards/students/CRD1001/cards', { cookie: registrar.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const cards = res.data.cards;
  assert.ok(cards.length >= 3, 'CRD1001 accumulates a real history');

  const dates = cards.map((c) => new Date(c.issuedAt).getTime());
  assert.deepEqual(dates, [...dates].sort((a, b) => b - a), 'newest card comes first');

  const names = ['original', 'replacement', 'renewal'];
  // The third record is the original card row, renewed in place in the renew
  // test — so its kind reflects that it is now a renewal.
  cards.forEach((c, i) => {
    assert.ok(c.history.length >= 1, `every variant has at least its issue entry (${i})`);
    if (names[i]) assert.equal(c.kind, names[i]);
  });
  assert.ok(cards.some((c) => c.status === 'revoked'));

  const forbidden = await request('GET', '/api/cards/students/CRD1001/cards', { cookie: teacher.cookie });
  assert.equal(forbidden.status, 403, 'ID cards belong to the registrar; a teacher cannot read card history');
});