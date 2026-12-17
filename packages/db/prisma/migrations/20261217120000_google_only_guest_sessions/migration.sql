ALTER TABLE "user" ADD COLUMN "isAnonymous" BOOLEAN NOT NULL DEFAULT false;

-- Keep users and trips. Require existing password-only accounts to continue with Google.
DELETE FROM "session" AS s
WHERE EXISTS (SELECT 1 FROM "account" AS a WHERE a."userId" = s."userId" AND a."providerId" = 'credential')
  AND NOT EXISTS (SELECT 1 FROM "account" AS a WHERE a."userId" = s."userId" AND a."providerId" = 'google');

-- Preserve legacy account records for history and reconciliation, but remove password hashes.
UPDATE "account" SET "password" = NULL WHERE "providerId" = 'credential';
