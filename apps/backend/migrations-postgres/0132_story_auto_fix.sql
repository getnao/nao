ALTER TABLE "story" ADD COLUMN "auto_fix_refresh_failures" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "story" ADD COLUMN "auto_fix_attempted_at" timestamp;