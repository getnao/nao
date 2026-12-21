ALTER TABLE "project" ADD COLUMN "user_attributes" jsonb;--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "attributes" jsonb;