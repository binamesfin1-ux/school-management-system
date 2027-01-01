// Expression evaluator for the in-exam calculator.
//
// Deliberately NOT eval()/Function(): an exam is exactly the situation where a
// student might try to paste something clever into a text box, and a calculator
// built on eval would happily run it. This parses the expression itself into a
// tree and evaluates only the operators it knows about, so no input can escape
// the maths.
//
// Supports: + - * / % ^ ( ), unary +/-, postfix ! (factorial), and the
// functions sqrt, cbrt, abs, ln, log, exp, sin, cos, tan, asin, acos, atan,
// sinh, cosh, tanh, plus constants pi and e, and a remembered `ans`.

const CONSTANTS = {
  pi: Math.PI,
  'π': Math.PI,
  e: Math.E
};

const FUNCTIONS = {
  sqrt: { arity: 1, fn: x => Math.sqrt(x) },
  cbrt: { arity: 1, fn: x => Math.cbrt(x) },
  abs: { arity: 1, fn: x => Math.abs(x) },
  ln: { arity: 1, fn: x => Math.log(x) },
  log: { arity: 1, fn: x => Math.log10(x) },
  log2: { arity: 1, fn: x => Math.log2(x) },
  exp: { arity: 1, fn: x => Math.exp(x) },
  // Maths exams mean degrees unless the display says otherwise, so the
  // trigonometric functions take a degree flag set by the calculator UI.
  sin: { arity: 1, fn: (x, deg) => Math.sin(deg ? (x * Math.PI) / 180 : x) },
  cos: { arity: 1, fn: (x, deg) => Math.cos(deg ? (x * Math.PI) / 180 : x) },
  tan: { arity: 1, fn: (x, deg) => Math.tan(deg ? (x * Math.PI) / 180 : x) },
  asin: { arity: 1, fn: (x, deg) => (deg ? (Math.asin(x) * 180) / Math.PI : Math.asin(x)) },
  acos: { arity: 1, fn: (x, deg) => (deg ? (Math.acos(x) * 180) / Math.PI : Math.acos(x)) },
  atan: { arity: 1, fn: (x, deg) => (deg ? (Math.atan(x) * 180) / Math.PI : Math.atan(x)) },
  sinh: { arity: 1, fn: x => Math.sinh(x) },
  cosh: { arity: 1, fn: x => Math.cosh(x) },
  tanh: { arity: 1, fn: x => Math.tanh(x) },
  round: { arity: 1, fn: x => Math.round(x) },
  floor: { arity: 1, fn: x => Math.floor(x) },
  ceil: { arity: 1, fn: x => Math.ceil(x) }
};

// Display characters mapped onto what the parser understands.
const NORMALISE = {
  '×': '*',
  '✕': '*',
  '·': '*',
  '−': '-',
  '–': '-',
  '÷': '/',
  '^': '^',
  '√': 'sqrt',
  '∛': 'cbrt',
  'π': 'π',
  ',': ''
};

function tokenize(input) {
  const src = String(input).replace(/\s+/g, '');
  const tokens = [];
  let i = 0;

  while (i < src.length) {
    const ch = src[i];

    if (/[0-9.]/.test(ch)) {
      let num = '';
      let dots = 0;
      while (i < src.length && /[0-9.]/.test(src[i])) {
        if (src[i] === '.') {
          dots += 1;
          if (dots > 1) throw new Error('Malformed number');
        }
        num += src[i];
        i += 1;
      }
      const value = Number(num);
      if (!Number.isFinite(value)) throw new Error('Malformed number');
      tokens.push({ type: 'num', value });
      continue;
    }

    if (/[a-zπ]/i.test(ch)) {
      let name = '';
      while (i < src.length && /[a-z0-9π]/i.test(src[i])) {
        name += src[i];
        i += 1;
      }
      const lower = name.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(CONSTANTS, lower)) {
        tokens.push({ type: 'num', value: CONSTANTS[lower] });
      } else if (FUNCTIONS[lower]) {
        // `log(` and `log2` both arrive here; only accept a function name if it
        // is actually applied, otherwise the user typed a bare name.
        if (src[i] !== '(') throw new Error(`Unknown name: ${name}`);
        tokens.push({ type: 'fn', name: lower });
      } else if (lower === 'ans') {
        tokens.push({ type: 'num', value: 'ans' });
      } else {
        throw new Error(`Unknown name: ${name}`);
      }
      continue;
    }

    const mapped = NORMALISE[ch];
    if (mapped !== undefined && !'+-*/^()!%'.includes(ch)) {
      // A symbol that stands for a longer token (√, ×, ÷ …) is re-scanned as
      // text so it can be picked up by the name/number branches above.
      const expanded = src.slice(0, i) + mapped + src.slice(i + 1);
      return tokenize(expanded);
    }

    if ('+-*/^()!%'.includes(ch)) {
      tokens.push({ type: ch === '(' || ch === ')' ? ch : 'op', value: ch });
      i += 1;
      continue;
    }

    throw new Error(`Unexpected character: ${ch}`);
  }

  return tokens;
}

// Recursive-descent parser: expr -> term ((+|-) term)*, term -> power
// ((*|/|%) power)*, power -> postfix ('^' unary)?  (right associative),
// unary -> ('+'|'-') unary | power, postfix -> primary ('!')*
//
// Note the placement of power and unary: `power` starts from `postfix`, and
// `unary` is what sits above it. That ordering is what makes -2^2 evaluate to
// -4 (negate the square) rather than 4 (square the negation), which is what
// every school calculator and textbook does. Swapping the two would silently
// give students the wrong answer to a question they are being marked on.
function parse(tokens) {
  let pos = 0;
  const peek = () => tokens[pos];
  const eat = (type, value) => {
    const t = tokens[pos];
    if (!t || t.type !== type || (value !== undefined && t.value !== value)) {
      throw new Error(`Expected ${value || type}`);
    }
    pos += 1;
    return t;
  };

  function parseExpr() {
    let node = parseTerm();
    while (peek() && peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = tokens[pos++].value;
      node = { kind: 'binary', op, left: node, right: parseTerm() };
    }
    return node;
  }

  function parseTerm() {
    // Operands go through parseUnary so `3*-2` and `3/-2` are accepted, while
    // the sign still binds looser than `^` because parseUnary sits above power.
    let node = parseUnary();
    while (peek() && peek().type === 'op' && ['*', '/', '%'].includes(peek().value)) {
      const op = tokens[pos++].value;
      node = { kind: 'binary', op, left: node, right: parseUnary() };
    }
    return node;
  }

  function parsePower() {
    const base = parsePostfix();
    if (peek() && peek().type === 'op' && peek().value === '^') {
      pos += 1;
      // Recursing into parsePower keeps 2^3^2 right-associative (2^(3^2));
      // parseUnary on the exponent lets a student type 2^-3.
      return { kind: 'binary', op: '^', left: base, right: parseUnary() };
    }
    return base;
  }

  function parseUnary() {
    if (peek() && peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = tokens[pos++].value;
      return { kind: 'unary', op, operand: parseUnary() };
    }
    return parsePower();
  }

  function parsePostfix() {
    let node = parsePrimary();
    while (peek() && peek().type === 'op' && peek().value === '!') {
      pos += 1;
      node = { kind: 'factorial', operand: node };
    }
    return node;
  }

  function parsePrimary() {
    const t = peek();
    if (!t) throw new Error('Incomplete expression');
    if (t.type === 'num') {
      pos += 1;
      return { kind: 'num', value: t.value };
    }
    if (t.type === 'fn') {
      pos += 1;
      eat('(');
      const arg = parseExpr();
      eat(')');
      return { kind: 'call', name: t.name, arg };
    }
    if (t.type === '(') {
      pos += 1;
      const inner = parseExpr();
      eat(')');
      return inner;
    }
    throw new Error('Incomplete expression');
  }

  const ast = parseExpr();
  if (pos !== tokens.length) throw new Error('Unexpected trailing input');
  return ast;
}

function factorial(n) {
  if (n < 0 || !Number.isInteger(n)) throw new Error('Factorial needs a whole number');
  if (n > 170) throw new Error('Result is too large');
  let out = 1;
  for (let i = 2; i <= n; i += 1) out *= i;
  return out;
}

function evalNode(node, ctx) {
  switch (node.kind) {
    case 'num':
      if (node.value === 'ans') {
        if (ctx.ans === null) throw new Error('No previous answer');
        return ctx.ans;
      }
      return node.value;
    case 'unary': {
      const v = evalNode(node.operand, ctx);
      return node.op === '-' ? -v : v;
    }
    case 'factorial':
      return factorial(evalNode(node.operand, ctx));
    case 'call': {
      const def = FUNCTIONS[node.name];
      if (!def) throw new Error(`Unknown function: ${node.name}`);
      return def.fn(evalNode(node.arg, ctx), ctx.degrees);
    }
    case 'binary': {
      const a = evalNode(node.left, ctx);
      const b = evalNode(node.right, ctx);
      switch (node.op) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/':
          if (b === 0) throw new Error('Cannot divide by zero');
          return a / b;
        case '%':
          if (b === 0) throw new Error('Cannot divide by zero');
          return a % b;
        case '^': return a ** b;
        default: throw new Error('Unknown operator');
      }
    }
    default:
      throw new Error('Malformed expression');
  }
}

// Evaluate a display expression. Returns a number, or throws an Error whose
// message is safe to show the student.
export function evaluate(expression, { degrees = true, ans = null } = {}) {
  const trimmed = String(expression == null ? '' : expression).trim();
  if (!trimmed) throw new Error('Nothing to calculate');
  const result = evalNode(parse(tokenize(trimmed)), { degrees, ans });
  if (typeof result !== 'number' || Number.isNaN(result)) throw new Error('Not a number');
  if (!Number.isFinite(result)) throw new Error('Result is too large');
  return result;
}

// Render a result for the display: integers stay clean, and long values are
// trimmed rather than filling the screen with digits.
export function formatResult(value, precision = 10) {
  if (!Number.isFinite(value)) return 'Error';
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return String(value);
  const rounded = Number(value.toPrecision(precision));
  return String(rounded);
}

// Button definitions shared by the calculator UI.
export const BASIC_KEYS = [
  { label: 'AC', insert: 'clear' },
  { label: '⌫', insert: 'back' },
  { label: '%', insert: '%' },
  { label: '÷', insert: '/' },
  { label: '7', insert: '7' }, { label: '8', insert: '8' }, { label: '9', insert: '9' },
  { label: '×', insert: '*' },
  { label: '4', insert: '4' }, { label: '5', insert: '5' }, { label: '6', insert: '6' },
  { label: '−', insert: '-' },
  { label: '1', insert: '1' }, { label: '2', insert: '2' }, { label: '3', insert: '3' },
  { label: '+', insert: '+' },
  { label: '0', insert: '0' }, { label: '.', insert: '.' },
  { label: '(', insert: '(' }, { label: ')', insert: ')' },
  { label: '=', insert: 'equals' }
];

export const SCIENTIFIC_KEYS = [
  { label: 'sin', insert: 'sin(' },
  { label: 'cos', insert: 'cos(' },
  { label: 'tan', insert: 'tan(' },
  { label: '√', insert: 'sqrt(' },
  { label: 'x²', insert: '^2' },
  { label: 'xʸ', insert: '^' },
  { label: 'ln', insert: 'ln(' },
  { label: 'log', insert: 'log(' },
  { label: 'π', insert: 'pi' },
  { label: 'e', insert: 'e' },
  { label: '|x|', insert: 'abs(' },
  { label: '1/x', insert: '1/' },
  { label: 'n!', insert: '!' },
  { label: '±', insert: 'negate' }
];