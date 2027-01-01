const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  PHONE_CLASS,
  findPhone,
  createPhoneWatch
} = require('../src/phone');

// A phone must be confirmed over more than one frame, and one phone must not
// create an endless stream of snapshots. These tests pin that behaviour without
// needing a camera or the detector model.

describe('findPhone', () => {
  test('ignores other classes and low-confidence hits', () => {
    assert.equal(findPhone(null), null);
    assert.equal(findPhone([]), null);
    assert.equal(findPhone([
      { class: 'person', score: 0.99, bbox: [1, 2, 3, 4] },
      { class: PHONE_CLASS, score: 0.2, bbox: [1, 2, 3, 4] }
    ]), null);
  });

  test('keeps the strongest phone and a primitive bounding box', () => {
    const hit = findPhone([
      { class: PHONE_CLASS, score: 0.61, bbox: [10, 20, 30, 40] },
      { class: PHONE_CLASS, score: 0.92, bbox: [1, 2, 3, 4] }
    ]);
    assert.equal(hit.score, 0.92);
    assert.deepEqual(hit.bbox, [1, 2, 3, 4]);
  });

  test('uses a custom score floor', () => {
    assert.equal(findPhone([{ class: PHONE_CLASS, score: 0.4 }], 0.3).score, 0.4);
    assert.equal(findPhone([{ class: PHONE_CLASS, score: 0.4 }], 0.5), null);
  });

  test('accepts a moderate-confidence phone by default so real webcam hits are not dropped', () => {
    assert.equal(findPhone([{ class: PHONE_CLASS, score: 0.4 }]).score, 0.4);
    assert.equal(findPhone([{ class: PHONE_CLASS, score: 0.31 }]).score, 0.31);
    assert.equal(findPhone([{ class: PHONE_CLASS, score: 0.29 }]), null);
  });
});

describe('createPhoneWatch', () => {
  test('a moderate detection needs two frames and triggers once', () => {
    const watch = createPhoneWatch({ confirmations: 2, cooldownMs: 1000 });
    const phone = [{ class: PHONE_CLASS, score: 0.6, bbox: [1, 2, 3, 4] }];

    assert.equal(watch.observe(phone, 1000).trigger, false);
    const second = watch.observe(phone, 1001);
    assert.equal(second.trigger, true);
    assert.equal(second.score, 0.6);

    // After a report the streak restarts; the same phone needs confirmation
    // again rather than firing every frame.
    assert.equal(watch.observe(phone, 1002).trigger, false);
  });

  test('a very high-confidence phone fires on the first frame', () => {
    const watch = createPhoneWatch({ confirmations: 2, cooldownMs: 12000 });
    const phone = [{ class: PHONE_CLASS, score: 0.92, bbox: [10, 20, 30, 40] }];

    const first = watch.observe(phone, 1000);
    assert.equal(first.trigger, true);
    assert.equal(first.score, 0.92);
    assert.deepEqual(first.bbox, [10, 20, 30, 40]);
    assert.equal(watch.observe(phone, 1500).trigger, false, 'cooldown still applies');
  });

  test('the fast-score threshold is configurable', () => {
    const watch = createPhoneWatch({ confirmations: 2, fastScore: 0.5, cooldownMs: 0 });
    const phone = [{ class: PHONE_CLASS, score: 0.55 }];
    assert.equal(watch.observe(phone, 1000).trigger, true);
  });

  test('a hit after an expired window needs a fresh confirmation', () => {
    const watch = createPhoneWatch({ confirmations: 2, cooldownMs: 0 });
    const phone = [{ class: PHONE_CLASS, score: 0.6 }];

    assert.equal(watch.observe(phone, 1).trigger, false);
    assert.equal(watch.observe([], 2).trigger, false);
    assert.equal(watch.observe(phone, 5000).trigger, false, 'earlier hit expired');
    assert.equal(watch.observe(phone, 5001).trigger, true);
  });

  test('a missed frame inside the confirmation window does not reset the streak', () => {
    const watch = createPhoneWatch({ confirmations: 2, cooldownMs: 0, windowMs: 2500 });
    const phone = [{ class: PHONE_CLASS, score: 0.6 }];

    assert.equal(watch.observe(phone, 1000).trigger, false);
    assert.equal(watch.observe([], 1300).trigger, false);
    assert.equal(watch.observe(phone, 1600).trigger, true);
  });

  test('hits outside the confirmation window expire', () => {
    const watch = createPhoneWatch({ confirmations: 2, cooldownMs: 0, windowMs: 2500 });
    const phone = [{ class: PHONE_CLASS, score: 0.6 }];

    assert.equal(watch.observe(phone, 1000).trigger, false);
    assert.equal(watch.observe(phone, 4000).trigger, false, 'first hit expired');
    assert.equal(watch.observe(phone, 4200).trigger, true);
  });

  test('the cooldown suppresses repeated reports of the same phone', () => {
    const watch = createPhoneWatch({ confirmations: 1, cooldownMs: 5000 });
    const phone = [{ class: PHONE_CLASS, score: 0.9 }];

    assert.equal(watch.observe(phone, 1000).trigger, true);
    assert.equal(watch.observe(phone, 2000).trigger, false);
    assert.equal(watch.observe(phone, 2000).cooldown, true);
    assert.equal(watch.observe(phone, 7000).trigger, true);
  });

  test('reset clears both the streak and the cooldown', () => {
    const watch = createPhoneWatch({ confirmations: 1, cooldownMs: 5000 });
    const phone = [{ class: PHONE_CLASS, score: 0.9 }];

    assert.equal(watch.observe(phone, 1000).trigger, true);
    watch.reset();
    assert.equal(watch.observe(phone, 1000).trigger, true);
  });
});
