-- Subscribers' own alert webhooks (Agentic Trading, 2026-12-09): a PartnerWebhook row can belong
-- to a user, who sets it in Settings. PartnerWebhook is a handful of rows; the foreign key takes a
-- brief lock on "User", so it waits at most 5s. Every statement re-runs safely.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "PartnerWebhook" ADD COLUMN IF NOT EXISTS "userId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "PartnerWebhook_userId_key" ON "PartnerWebhook"("userId");

DO $$ BEGIN
  ALTER TABLE "PartnerWebhook" ADD CONSTRAINT "PartnerWebhook_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
