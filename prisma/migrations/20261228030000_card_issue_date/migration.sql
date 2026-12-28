-- Bind each confirmed receipt to the date printed on its card, across school years.
ALTER TABLE "Payment" ADD COLUMN "cardIssuedDate" TEXT;
CREATE UNIQUE INDEX "Payment_studentId_cardIssuedDate_key" ON "Payment"("studentId", "cardIssuedDate");

-- Only match confirmed receipts payable by the day the existing card was issued.
WITH matches AS (
  SELECT DISTINCT ON (p."studentId") p.id, u."cardIssuedDate" AS issued
  FROM "Payment" p JOIN "User" u ON u.id = p."studentId" AND u."schoolId" = p."schoolId"
  WHERE u."cardId" IS NOT NULL AND u.role = 'STUDENT' AND u."cardIssuedDate" <> ''
    AND p.month = 'Carte scolaire' AND p.status = 'paid' AND p.currency = 'CDF' AND p."deletedAt" IS NULL
    AND to_char(p."createdAt", 'YYYY-MM-DD') <= u."cardIssuedDate"
    AND to_char(p."createdAt" + interval '1 year', 'YYYY-MM-DD') >= u."cardIssuedDate"
  ORDER BY p."studentId", p."createdAt" DESC, p.id
)
UPDATE "Payment" p SET "cardIssuedDate" = m.issued FROM matches m WHERE m.id = p.id;

