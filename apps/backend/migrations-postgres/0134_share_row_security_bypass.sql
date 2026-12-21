ALTER TABLE "shared_story" ADD COLUMN "row_security_bypass" text;--> statement-breakpoint
CREATE INDEX "notification_project_category_idx" ON "notification" USING btree ("project_id","category");