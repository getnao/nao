ALTER TABLE "organization" ADD COLUMN "cleanup_notice_id" text;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "cleanup_deadline_at" timestamp;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "cleanup_cancelled_at" timestamp;--> statement-breakpoint
UPDATE "organization"
SET "cleanup_notice_id" = notice."id",
    "cleanup_deadline_at" = notice."deadline_at",
    "cleanup_cancelled_at" = notice."cancelled_at"
FROM "workspace_cleanup_notice" AS notice
WHERE "organization"."id" = notice."org_id";--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_cleanup_notice_id_unique" UNIQUE("cleanup_notice_id");--> statement-breakpoint
DROP TABLE "workspace_cleanup_notice";