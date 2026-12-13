ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "Payment_schoolId_idempotencyKey_key"
  ON "Payment"("schoolId", "idempotencyKey");
