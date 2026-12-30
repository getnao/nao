ALTER TABLE "user" ADD COLUMN "messaging_provider_code_expires_at" timestamp;--> statement-breakpoint
UPDATE "user" SET "messaging_provider_code" = NULL;