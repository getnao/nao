DROP INDEX `activity_projectId_idx`;--> statement-breakpoint
CREATE INDEX `activity_projectId_startedAt_idx` ON `activity` (`project_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `activity_status_startedAt_idx` ON `activity` (`status`,`started_at`);--> statement-breakpoint
DROP INDEX `chat_userId_idx`;--> statement-breakpoint
DROP INDEX `chat_projectId_idx`;--> statement-breakpoint
CREATE INDEX `chat_project_deleted_updated_idx` ON `chat` (`project_id`,`deleted_at`,`updated_at`);--> statement-breakpoint
CREATE INDEX `chat_user_deleted_updated_idx` ON `chat` (`user_id`,`deleted_at`,`updated_at`);--> statement-breakpoint
DROP INDEX `llm_inference_projectId_idx`;--> statement-breakpoint
CREATE INDEX `llm_inference_projectId_createdAt_idx` ON `llm_inference` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `llm_inference_chatId_idx` ON `llm_inference` (`chat_id`);--> statement-breakpoint
DROP INDEX `log_projectId_idx`;--> statement-breakpoint
CREATE INDEX `log_projectId_createdAt_idx` ON `log` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `agent_stream_run_streamId_idx` ON `agent_stream_run` (`stream_id`);--> statement-breakpoint
CREATE INDEX `chat_message_chatId_source_idx` ON `chat_message` (`chat_id`,`source`);--> statement-breakpoint
CREATE INDEX `chat_message_chatId_supersededAt_createdAt_idx` ON `chat_message` (`chat_id`,`superseded_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `parts_message_id_tool_state_idx` ON `message_part` (`message_id`,`tool_state`);--> statement-breakpoint
CREATE INDEX `parts_message_id_type_idx` ON `message_part` (`message_id`,`type`);--> statement-breakpoint
CREATE INDEX `notification_user_project_createdAt_idx` ON `notification` (`user_id`,`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `shared_chat_access_userId_idx` ON `shared_chat_access` (`user_id`);--> statement-breakpoint
CREATE INDEX `shared_story_access_userId_idx` ON `shared_story_access` (`user_id`);--> statement-breakpoint
CREATE INDEX `story_file_contentHash_idx` ON `story_file` (`content_hash`);