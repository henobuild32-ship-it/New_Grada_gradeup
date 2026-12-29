/** Ne jamais prendre le dénominateur ou le numéro de ligne pour la note. */
export function scoreFromOcrLine(line: string, maximum: number): number | undefined {
  const text = line.replace(/(\d),(\d)/g, '$1.$2');
  const fractions = [...text.matchAll(/(?<![\d./-])(\d{1,3}(?:\.\d{1,2})?)\s*(?:\/|sur)\s*(\d{1,3}(?:\.\d{1,2})?)(?![\d./])/gi)];
  if (fractions.length) {
    const [match] = fractions;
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
