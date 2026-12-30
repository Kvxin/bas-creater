/** Units annotate operands. The inspector decides how to store the result. */
export function evaluateNumericExpression(raw: string): number | null {
  if (!raw || raw.length > 4096) return null;
  let pos = 0;
  const literal = /(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/iy;
  const take = (token: string) => {
    while (pos < raw.length && /\s/.test(raw[pos]!)) pos++;
    if (!raw.startsWith(token, pos)) return false;
    pos += token.length;
    return true;
  };

  function factor(depth: number): number {
    if (depth > 32) return NaN;
    let sign = 1;
    while (take("+") || take("-")) {
      if (raw[pos - 1] === "-") sign *= -1;
    }
    let value: number;
    if (take("(")) {
      value = sum(depth + 1);
      if (!take(")")) return NaN;
    } else {
      literal.lastIndex = pos;
      const match = literal.exec(raw);
      if (!match) return NaN;
      pos = literal.lastIndex;
      value = Number(match[0]);
    }
    if (!take("%")) take("px");
    return Number.isFinite(value) ? sign * value : NaN;
  }

  function product(depth: number): number {
    let value = factor(depth);
    while (Number.isFinite(value)) {
      if (take("*")) value *= factor(depth);
      else if (take("/")) value /= factor(depth);
      else break;
    }
    return Number.isFinite(value) ? value : NaN;
  }

  function sum(depth: number): number {
    let value = product(depth);
    while (Number.isFinite(value)) {
      if (take("+")) value += product(depth);
      else if (take("-")) value -= product(depth);
      else break;
    }
    return value;
  }

  const value = sum(0);
  return pos === raw.length && Number.isFinite(value) ? value : null;
}

export interface NumericStepOptions {
  step?: number;
  minStep?: number;
  min?: number;
  max?: number;
  precision?: number;
  shiftKey?: boolean;
  altKey?: boolean;
}

export function stepNumericValue(current: number, deltaSteps: number, options: NumericStepOptions = {}) {
  const { step = 1, minStep = 0, min = -Infinity, max = Infinity, precision = 4 } = options;
  const multiplier = options.shiftKey ? 10 : options.altKey ? 0.1 : 1;
  const next = current + deltaSteps * Math.max(minStep, step * multiplier);
  const rounded = Number(next.toFixed(Math.min(12, Math.max(0, precision))));
  return Math.min(max, Math.max(min, rounded)) || 0;
}
