DROP INDEX "activity_projectId_idx";--> statement-breakpoint
DROP INDEX "chat_userId_idx";--> statement-breakpoint
DROP INDEX "chat_projectId_idx";--> statement-breakpoint
DROP INDEX "llm_inference_projectId_idx";--> statement-breakpoint
DROP INDEX "log_projectId_idx";--> statement-breakpoint
CREATE INDEX "activity_projectId_startedAt_idx" ON "activity" USING btree ("project_id","started_at");--> statement-breakpoint
CREATE INDEX "activity_status_startedAt_idx" ON "activity" USING btree ("status","started_at");--> statement-breakpoint
CREATE INDEX "agent_stream_run_streamId_idx" ON "agent_stream_run" USING btree ("stream_id");--> statement-breakpoint
CREATE INDEX "chat_project_deleted_updated_idx" ON "chat" USING btree ("project_id","deleted_at","updated_at");--> statement-breakpoint
CREATE INDEX "chat_user_deleted_updated_idx" ON "chat" USING btree ("user_id","deleted_at","updated_at");--> statement-breakpoint
CREATE INDEX "chat_message_chatId_source_idx" ON "chat_message" USING btree ("chat_id","source");--> statement-breakpoint
CREATE INDEX "chat_message_chatId_supersededAt_createdAt_idx" ON "chat_message" USING btree ("chat_id","superseded_at","created_at");--> statement-breakpoint
CREATE INDEX "llm_inference_projectId_createdAt_idx" ON "llm_inference" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "llm_inference_chatId_idx" ON "llm_inference" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX "log_projectId_createdAt_idx" ON "log" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "parts_message_id_tool_state_idx" ON "message_part" USING btree ("message_id","tool_state");--> statement-breakpoint
CREATE INDEX "parts_message_id_type_idx" ON "message_part" USING btree ("message_id","type");--> statement-breakpoint
CREATE INDEX "notification_user_project_createdAt_idx" ON "notification" USING btree ("user_id","project_id","created_at");--> statement-breakpoint
CREATE INDEX "shared_chat_access_userId_idx" ON "shared_chat_access" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "shared_story_access_userId_idx" ON "shared_story_access" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "story_file_contentHash_idx" ON "story_file" USING btree ("content_hash");