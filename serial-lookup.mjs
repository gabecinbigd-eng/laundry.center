export const minSerialDigits = 5;

export function serialInput(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function canSuggestSerial(value) {
  return value.length <= 64 && /^[a-z\d ._/-]+$/i.test(value) &&
    (value.match(/\d/g)?.length ?? 0) >= minSerialDigits;
}

export function serialRangeMatch(value, start, end) {
  const normalize = text => text.toUpperCase();
  const candidate = normalize(value);
  const lower = normalize(start);
  const upper = normalize(end);
  if (lower === upper) {
    const hit = lower.startsWith(candidate);
    return { hit, complete: hit && lower === candidate, serial: hit ? lower : candidate };
  }

  const parse = text => text.match(/^(.*?)(\d+)$/);
  const from = parse(lower);
  const to = parse(upper);
  const typed = parse(candidate);
  if (!from || !to || !typed || from[1] !== to[1] || from[2].length !== to[2].length ||
      (typed[1] && typed[1] !== from[1]) || typed[2].length > from[2].length) return { hit: false };

  const width = from[2].length;
  const lo = typed[2].padEnd(width, '0');
  const hi = typed[2].padEnd(width, '9');
  const hit = lo <= to[2] && hi >= from[2];
  return { hit, complete: hit && typed[2].length === width, serial: from[1] + typed[2] };
}
