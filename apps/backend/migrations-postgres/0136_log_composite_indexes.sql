CREATE INDEX "log_level_createdAt_idx" ON "log" USING btree ("level","created_at");--> statement-breakpoint
CREATE INDEX "log_projectId_createdAt_idx" ON "log" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "log_projectId_level_createdAt_idx" ON "log" USING btree ("project_id","level","created_at");