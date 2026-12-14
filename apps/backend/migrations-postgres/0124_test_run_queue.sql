DROP INDEX "test_run_active_project_idx";--> statement-breakpoint
ALTER TABLE "test_run" ADD COLUMN "threads" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "test_run" ADD COLUMN "plan" jsonb;--> statement-breakpoint
ALTER TABLE "test_run" ADD COLUMN "resume_count" integer DEFAULT 0 NOT NULL;