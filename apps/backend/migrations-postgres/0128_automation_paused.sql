ALTER TABLE "automation" ADD COLUMN "paused" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "automation" SET "paused" = true WHERE "scheduled_job_id" IN (SELECT "id" FROM "scheduled_job" WHERE "status" = 'paused');--> statement-breakpoint
UPDATE "automation" SET "paused" = true WHERE "scheduled_job_id" IS NULL AND "webhook_enabled" = false AND NOT EXISTS (SELECT 1 FROM jsonb_each("automation"."event_triggers") WHERE "value" -> 'enabled' = 'true'::jsonb);
