ALTER TABLE "organization" ADD COLUMN "cleanup_notice_id" text;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "cleanup_deadline_at" timestamp;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "cleanup_cancelled_at" timestamp;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "cleanup_notified_admin_ids" jsonb;--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_cleanup_notice_id_unique" UNIQUE("cleanup_notice_id");