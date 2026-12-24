const GENERATION_ROMAN_PAIRS = [
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
] as const;

export function formatGenerationNumeral(order: number): string {
  if (!Number.isInteger(order) || order < 1 || order > 39) {
    return String(order);
  }
  let remaining = order;
  let result = '';
  for (const [value, glyph] of GENERATION_ROMAN_PAIRS) {
    while (remaining >= value) {
      result += glyph;
      remaining -= value;
    }
  }
  return result;
}
