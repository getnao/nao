ALTER TABLE "project" ADD COLUMN "user_attributes" jsonb;--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "attributes" jsonb;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "synced_attributes" jsonb;