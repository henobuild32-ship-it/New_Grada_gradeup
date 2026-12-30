/** Ne jamais prendre le dénominateur ou le numéro de ligne pour la note. */
export function scoreFromOcrLine(line: string, maximum: number): number | undefined {
  const text = line.replace(/(\d),(\d)/g, '$1.$2');
  const fractions = [...text.matchAll(/(?<![\d./-])(\d{1,3}(?:\.\d{1,2})?)\s*(?:\/|sur)\s*(\d{1,3}(?:\.\d{1,2})?)(?![\d./])/gi)];
  if (fractions.length) {
    const [match] = fractions;
    const other = text.replace(match[0], '').replace(/^\s*\|?\s*\d{1,4}[.)|\s-]+\s*(?=\p{L})/u, '');
    if (/\d/.test(other)) return;
    if (fractions.length !== 1 || Number(match[2]) !== maximum || Number(match[1]) > maximum) return;
    return Number(match[1]);
  }
  if (/\d\s*\/|\/\s*\d|\d\s*sur\b/i.test(text)) return;
  const plain = text.replace(/^\s*\|?\s*\d{1,4}[.)|\s-]+\s*(?=\p{L})/u, '');
  const scores = [...plain.matchAll(/-?\d+(?:\.\d+)?/g)];
  if (scores.length !== 1 || !/\p{L}/u.test(plain)) return;
  const score = Number(scores[0][0]);
  return score >= 0 && score <= maximum ? score : undefined;
}

/** Only parse the selected cell. Never infer decimal placement from the maximum alone. */
export function scoreFromOcrCell(value: string, maximum: number, tenths = false) {
  const text = value.trim().replace(',', '.');
  if (tenths) {
    // Explicit teacher-selected format: one digit on each side of the separator.
    if (!/^\d\.?\d$/.test(text)) return;
    const score = Number(text.replace('.', '')) / 10;
    return score <= maximum ? score : undefined;
  }
  if (!/^\d{1,3}(?:\.\d{1,2})?(?:\s*(?:\/|sur)\s*\d{1,3}(?:\.\d{1,2})?)?$/i.test(text)) return;
  return scoreFromOcrLine('Note ' + text, maximum);
}

export function confirmedOcrMarks(marks: Record<string,unknown>, corrections: unknown) {
  if (!Array.isArray(corrections) || !Object.keys(marks).length) return false;
  const seen = new Set<string>();
  for (const item of corrections) {
    if (item?.confirmed !== true) continue;
    if (typeof item.studentId !== 'string' || seen.has(item.studentId) ||
      typeof item.score !== 'string' || !/^\d+(?:[.,]\d+)?$/.test(item.score.trim()) ||
      !Object.hasOwn(marks, item.studentId) || marks[item.studentId] !== Number(item.score.replace(',', '.'))) return false;
    seen.add(item.studentId);
  }
  return seen.size === Object.keys(marks).length;
}
