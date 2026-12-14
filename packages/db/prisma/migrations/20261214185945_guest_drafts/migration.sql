-- CreateTable
CREATE TABLE "guest_draft" (
    "id" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "document" JSONB NOT NULL,
    "sandbox" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "claimedAt" TIMESTAMP(3),
    "claimedBy" TEXT,
    "tripId" UUID,

    CONSTRAINT "guest_draft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "guest_draft_tokenHash_key" ON "guest_draft"("tokenHash");
