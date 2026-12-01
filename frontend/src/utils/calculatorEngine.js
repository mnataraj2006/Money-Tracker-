/**
 * Pure calculator expression engine for Cashly inline amount keypad.
 * Supports +, -, *, / with standard precedence, decimals, and safe formatting.
 */

const OPERATORS = ['+', '-', '*', '/'];

export function isOperator(ch) {
  return OPERATORS.includes(ch);
}

/**
 * Splits an expression string into numeric tokens and operator tokens.
 * Example: "450+700*2" -> ["450", "+", "700", "*", "2"]
 */
export function tokenize(expr) {
  if (!expr) return [];
  const tokens = [];
  let current = '';

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (isOperator(ch)) {
      if (current !== '') {
        tokens.push(current);
        current = '';
      }
      tokens.push(ch);
    } else {
      current += ch;
    }
  }

  if (current !== '') {
    tokens.push(current);
  }

  return tokens;
}

/**
 * Evaluates a clean arithmetic expression string.
 * Returns a clean numeric string (e.g. "2300" or "200.5") or null if invalid/div-by-zero.
 */
export function evaluateExpression(expr) {
  if (!expr || typeof expr !== 'string') return '';

  const tokens = tokenize(expr);
  if (tokens.length === 0) return '';

  // Drop trailing operator if user hits '=' on "450+"
  if (isOperator(tokens[tokens.length - 1])) {
    tokens.pop();
  }

  if (tokens.length === 0) return '';

  // Parse numbers
  const parsed = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (isOperator(tok)) {
      parsed.push(tok);
    } else {
      const num = parseFloat(tok);
      if (isNaN(num)) return null;
      parsed.push(num);
    }
  }

  // First pass: * and /
  const pass1 = [parsed[0]];
  for (let i = 1; i < parsed.length; i += 2) {
    const op = parsed[i];
    const rhs = parsed[i + 1];
    if (rhs === undefined) break;

    if (op === '*') {
      pass1[pass1.length - 1] = pass1[pass1.length - 1] * rhs;
    } else if (op === '/') {
      if (rhs === 0) return null;
      pass1[pass1.length - 1] = pass1[pass1.length - 1] / rhs;
    } else {
      pass1.push(op, rhs);
    }
  }

  // Second pass: + and -
  let result = pass1[0];
  for (let i = 1; i < pass1.length; i += 2) {
    const op = pass1[i];
    const rhs = pass1[i + 1];
    if (rhs === undefined) break;
    if (op === '+') result += rhs;
    else if (op === '-') result -= rhs;
  }

  if (!isFinite(result) || isNaN(result)) return null;

  // Avoid negative amounts from subtraction if needed? Keep exact math, round float noise
  const rounded = Math.round((result + Number.EPSILON) * 1e6) / 1e6;
  return String(rounded);
}

export function appendDigit(expr, digit) {
  const s = expr || '';
  const tokens = tokenize(s);
  const last = tokens[tokens.length - 1];

  // If current number token is "0" (without decimal), replace leading 0
  if (last === '0') {
    if (digit === '0') return s;
    return s.slice(0, -1) + digit;
  }

  return s + digit;
}

export function appendDecimal(expr) {
  const s = expr || '';
  if (s === '' || isOperator(s[s.length - 1])) {
    return s + '0.';
  }

  const tokens = tokenize(s);
  const last = tokens[tokens.length - 1] || '';
  if (last.includes('.')) {
    return s;
  }

  return s + '.';
}

export function appendOperator(expr, op) {
  if (!isOperator(op)) return expr || '';
  const s = expr || '';
  if (s === '') return '';

  // Replace trailing operator
  if (isOperator(s[s.length - 1])) {
    return s.slice(0, -1) + op;
  }

  // Strip trailing dot before operator
  if (s[s.length - 1] === '.') {
    return s.slice(0, -1) + op;
  }

  return s + op;
}

export function backspaceExpression(expr) {
  if (!expr) return '';
  return expr.slice(0, -1);
}

export function hasOperator(expr) {
  if (!expr) return false;
  return OPERATORS.some((op) => expr.includes(op));
}

/**
 * Formats a numeric string with Indian comma grouping while preserving decimals.
 */
export function formatNumericDisplay(val) {
  if (val === '' || val === null || val === undefined) return '';
  const str = String(val);
  const parts = str.split('.');
  const intPart = parts[0];
  const decPart = parts[1];

  const num = Number(intPart);
  const formattedInt = !isNaN(num) && intPart !== ''
    ? num.toLocaleString('en-IN')
    : intPart;

  if (parts.length > 1) {
    return `${formattedInt}.${decPart}`;
  }
  return formattedInt;
}

const OP_DISPLAY = {
  '+': ' + ',
  '-': ' − ',
  '*': ' × ',
  '/': ' ÷ ',
};

export function formatExpressionDisplay(expr) {
  if (!expr) return '';
  const tokens = tokenize(expr);
  return tokens
    .map((tok) => (isOperator(tok) ? OP_DISPLAY[tok] : formatNumericDisplay(tok)))
    .join('');
}
