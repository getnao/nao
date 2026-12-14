ALTER TABLE "llm_inference" ADD COLUMN "story_id" text;--> statement-breakpoint
ALTER TABLE "llm_inference" ADD COLUMN "activity_id" text;--> statement-breakpoint
ALTER TABLE "story" ADD COLUMN "daily_cost_limit_usd" double precision;--> statement-breakpoint
ALTER TABLE "llm_inference" ADD CONSTRAINT "llm_inference_story_id_story_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."story"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_inference" ADD CONSTRAINT "llm_inference_activity_id_activity_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activity"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "llm_inference_story_createdAt_idx" ON "llm_inference" USING btree ("story_id","created_at");--> statement-breakpoint
CREATE INDEX "llm_inference_activityId_idx" ON "llm_inference" USING btree ("activity_id");