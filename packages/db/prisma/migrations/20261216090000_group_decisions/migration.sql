-- F04: explicit final approver and proposals (activity / destination suggestions).
ALTER TABLE "trip" ADD COLUMN "finalApproverId" TEXT;
ALTER TABLE "comment" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'comment';

