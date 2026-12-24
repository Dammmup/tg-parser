/** Казахстанские номера телефонов: поиск в тексте объявления и единый вид +7XXXXXXXXXX. */

// мобильные 700–708, 747, 750, 751, 760–764, 771, 775–778 и городские 71X, 72X
const CODE = "7(?:0[0-8]|47|5[01]|6[0-4]|7[15-8]|[12]\\d)";
const GAP = "[ \\t\\u00a0().\\-–]{0,3}";
// с кодом страны: +7 701 123-45-67, 8(701)1234567, 87011234567
const WITH_PREFIX = `(?:\\+?7|8)${GAP}${CODE}${GAP}\\d{3}${GAP}\\d{2}${GAP}\\d{2}`;
// без кода страны верим только слитной записи: «700 800 12 60» чаще оказывается размерами
const BARE = `${CODE}\\d{7}`;
const PHONE_RE = new RegExp(`(?<!\\d|\\d[.,])(?:${WITH_PREFIX}|${BARE})(?![\\d]|[.,]\\d)`, "g");
const VALID = new RegExp(`^7${CODE}\\d{7}$`);

/** «8 (701) 123-45-67» → «+77011234567»; не похоже на казахстанский номер → null. */
export function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, "");
  if (d.length === 10) d = `7${d}`;
  else if (d.length === 11 && d[0] === "8") d = `7${d.slice(1)}`;
  return VALID.test(d) ? `+${d}` : null;
}

/** Номера из текста без повторов, не больше трёх. Цены, размеры и id номерами не считаются. */
export function extractPhones(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(PHONE_RE)) {
    const p = normalizePhone(m[0]);
    if (p) out.add(p);
  }
  return [...out].slice(0, 3);
}
