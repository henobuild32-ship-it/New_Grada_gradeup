// Server configuration controlled by the GradeUp deployment owner.
// Never use an amount from a school profile or the client for this tariff.
export function cardPriceCdf() {
  const configured = process.env.GRADEUP_CARD_PRICE_CDF?.trim() || '';
  const amount = Number(configured);
  return /^[1-9]\d*$/.test(configured) && amount <= 10_000_000 ? amount : 10_000;
}
