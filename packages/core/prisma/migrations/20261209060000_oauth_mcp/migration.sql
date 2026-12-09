-- OAuth for the MCP server (apps/api/src/routes/oauth.ts; owner decision 2026-12-09, "OAuth from
-- the start"): apps users connect, their authorization requests, grants and hashed tokens. New
-- tables only; the grant's foreign key to "User" takes a brief lock there, so it waits at most 5s
-- rather than queueing behind a long query. Every statement re-runs safely.
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS "OAuthClient" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "clientUri" TEXT,
    "redirectUris" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadataFetchedAt" TIMESTAMP(3),
    CONSTRAINT "OAuthClient_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "OAuthAuthRequest" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "state" TEXT,
    "scope" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "codeHash" TEXT,
    "codeExpiresAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "grantId" TEXT,
    CONSTRAINT "OAuthAuthRequest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "OAuthGrant" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "OAuthGrant_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "OAuthToken" (
    "id" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "OAuthToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "OAuthAuthRequest_codeHash_key" ON "OAuthAuthRequest"("codeHash");
CREATE INDEX IF NOT EXISTS "OAuthAuthRequest_expiresAt_idx" ON "OAuthAuthRequest"("expiresAt");
CREATE INDEX IF NOT EXISTS "OAuthGrant_userId_revokedAt_idx" ON "OAuthGrant"("userId", "revokedAt");
CREATE UNIQUE INDEX IF NOT EXISTS "OAuthToken_tokenHash_key" ON "OAuthToken"("tokenHash");
CREATE INDEX IF NOT EXISTS "OAuthToken_grantId_idx" ON "OAuthToken"("grantId");
CREATE INDEX IF NOT EXISTS "OAuthToken_expiresAt_idx" ON "OAuthToken"("expiresAt");

DO $$ BEGIN
  ALTER TABLE "OAuthAuthRequest" ADD CONSTRAINT "OAuthAuthRequest_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "OAuthClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "OAuthGrant" ADD CONSTRAINT "OAuthGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "OAuthGrant" ADD CONSTRAINT "OAuthGrant_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "OAuthClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "OAuthToken" ADD CONSTRAINT "OAuthToken_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "OAuthGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
