ALTER TABLE "automation" ADD COLUMN "admin_mode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "automation_run" ADD COLUMN "admin_mode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_message" ADD COLUMN "admin_mode" boolean DEFAULT false NOT NULL;