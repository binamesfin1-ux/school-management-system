const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

// The client is an ES module bundle, so the evaluator cannot be require()d from
// this CommonJS test file. Dynamic import with an explicit file URL is the
// supported way to reach it, and it also proves the module has no dependency on
// the DOM or on the Axios layer before it gets imported into the exam page.
const calculatorUrl = pathToFileURL(
  path.join(__dirname, '..', '..', 'client', 'src', 'utils', 'calculator.js')
).href;

let calculator;
test('load calculator module', async () => {
  calculator = await import(calculatorUrl);
  assert.equal(typeof calculator.evaluate, 'function');
  assert.equal(typeof calculator.formatResult, 'function');
});

describe('calculator evaluate', () => {
  test('arithmetic with correct precedence', () => {
    const { evaluate } = calculator;
    assert.equal(evaluate('2+3*4'), 14, 'multiplication before addition');
    assert.equal(evaluate('(2+3)*4'), 20, 'parentheses override precedence');
    assert.equal(evaluate('10-2-3'), 5, 'subtraction is left associative');
    assert.equal(evaluate('100/5/2'), 10, 'division is left associative');
    assert.equal(evaluate('7%3'), 1, 'modulo');
  });

  test('powers are right associative', () => {
    const { evaluate } = calculator;
    assert.equal(evaluate('2^3^2'), 512, '2^(3^2)');
    assert.equal(evaluate('2^3'), 8);
    assert.equal(evaluate('9^(1/2)'), 3, 'sqrt via exponent');
  });

  test('unary minus and negation', () => {
    const { evaluate } = calculator;
    assert.equal(evaluate('-5'), -5);
    assert.equal(evaluate('-2^2'), -4, 'unary minus binds looser than power');
    assert.equal(evaluate('3*-2'), -6);
    assert.equal(evaluate('--5'), 5, 'double negation');
  });

  test('display symbols map to operators', () => {
    const { evaluate } = calculator;
    assert.equal(evaluate('6×7'), 42, 'multiplication sign');
    assert.equal(evaluate('8÷2'), 4, 'division sign');
    assert.equal(evaluate('9−4'), 5, 'minus sign');
  });

  test('scientific functions in degrees by default', () => {
    const { evaluate } = calculator;
    assert.ok(Math.abs(evaluate('sin(30)') - 0.5) < 1e-9, 'sin 30 deg');
    assert.ok(Math.abs(evaluate('cos(60)') - 0.5) < 1e-9, 'cos 60 deg');
    assert.ok(Math.abs(evaluate('tan(45)') - 1) < 1e-9, 'tan 45 deg');
    // Radians must give a different answer, proving the degree flag is honoured.
    assert.ok(Math.abs(evaluate('sin(30)', { degrees: false }) - 0.5) > 1e-6);
    assert.ok(Math.abs(evaluate('log(1000)') - 3) < 1e-9, 'log base 10');
    assert.ok(Math.abs(evaluate('log2(8)') - 3) < 1e-9, 'log base 2');
    assert.ok(Math.abs(evaluate('ln(e)') - 1) < 1e-9, 'natural log of e');
    assert.equal(evaluate('sqrt(81)'), 9);
    assert.equal(evaluate('cbrt(27)'), 3);
    assert.equal(evaluate('abs(0-7)'), 7);
  });

  test('constants', () => {
    const { evaluate } = calculator;
    assert.ok(Math.abs(evaluate('pi') - Math.PI) < 1e-12, 'pi');
    assert.ok(Math.abs(evaluate('π') - Math.PI) < 1e-12, 'pi symbol');
    assert.ok(Math.abs(evaluate('2*pi') - 2 * Math.PI) < 1e-12, 'pi in an expression');
  });

  test('factorial on whole numbers', () => {
    const { evaluate } = calculator;
    assert.equal(evaluate('5!'), 120);
    assert.equal(evaluate('0!'), 1);
    assert.equal(evaluate('3!+1'), 7);
    assert.throws(() => evaluate('2.5!'), /whole number/);
  });

  test('ans recalls the previous result', () => {
    const { evaluate } = calculator;
    assert.equal(evaluate('ans+1', { ans: 41 }), 42);
    assert.throws(() => evaluate('ans+1'), /No previous answer/);
  });

  test('rejects malformed and hostile input instead of evaluating it', () => {
    const { evaluate } = calculator;
    assert.throws(() => evaluate(''), /Nothing to calculate/);
    assert.throws(() => evaluate('2+'), /Incomplete/);
    assert.throws(() => evaluate('(2+3'), /Expected \)/);
    assert.throws(() => evaluate('2+3)'), /trailing/);
    assert.throws(() => evaluate('1.2.3'), /Malformed number/);
    assert.throws(() => evaluate('2++*3'), /Expected|Unexpected|Incomplete/);
    assert.throws(() => evaluate('alert(1)'), /Unknown name/);
    assert.throws(() => evaluate('constructor'), /Unknown name/);
    assert.throws(() => evaluate('window'), /Unknown name/);
    assert.throws(() => evaluate('1/0'), /divide by zero/);
    // `extra` is not a known name, so the tokenizer rejects it before the
    // trailing-input check is even reached.
    assert.throws(() => evaluate('sqrt(4)extra'), /Unknown name/);
    assert.throws(() => evaluate('2+3)'), /trailing/);
  });

  test('cannot reach JavaScript globals', () => {
    // If the evaluator were built on eval/Function these payloads would resolve
    // to real objects instead of failing to parse.
    const { evaluate } = calculator;
    for (const payload of ['globalThis', 'process.exit(1)', 'this', '[]', '{}', '"str"', 'true']) {
      assert.throws(() => evaluate(payload), Error, `payload rejected: ${payload}`);
    }
  });
});

describe('calculator formatResult', () => {
  test('keeps integers clean and trims long values', () => {
    const { formatResult } = calculator;
    assert.equal(formatResult(42), '42');
    assert.equal(formatResult(-7), '-7');
    assert.equal(formatResult(0.1 + 0.2), '0.3', 'float noise is rounded away');
    assert.equal(formatResult(1 / 3), '0.3333333333');
  });
});

describe('calculator key maps', () => {
  test('every button leaves the display in a recoverable state', () => {
    const { BASIC_KEYS, SCIENTIFIC_KEYS, evaluate } = calculator;
    const commands = new Set(['clear', 'back', 'equals', 'negate']);
    for (const key of [...BASIC_KEYS, ...SCIENTIFIC_KEYS]) {
      assert.ok(key.label && key.insert, 'key needs a label and an action');
      if (commands.has(key.insert)) continue;
      // A few keys are only meaningful as a prefix (`x²` appends an exponent to
      // what is already typed, `±` and the closing bracket complete a pending
      // expression), so on their own they are expected to be incomplete.
      const prefixOnly = ['^2', '^', '(', ')', '%', '!'].includes(key.insert);
      try {
        evaluate(key.insert);
        if (prefixOnly) assert.fail(`key ${key.label} should be incomplete on its own`);
      } catch (err) {
        if (prefixOnly) {
          assert.ok(
            /Incomplete|Expected|Malformed/.test(String(err.message)),
            `key ${key.label} gave an unhelpful error: ${err.message}`
          );
        } else {
          assert.ok(
            /Incomplete|Expected|Unknown name|Malformed/.test(String(err.message)),
            `key ${key.label} produced an unusable state: ${err.message}`
          );
        }
      }
    }
  });
});