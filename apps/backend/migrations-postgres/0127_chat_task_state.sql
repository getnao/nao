CREATE TABLE "chat_task_state" (
	"user_id" text NOT NULL,
	"chat_id" text NOT NULL,
	"settled_at" timestamp,
	"snoozed_until" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "chat_task_state_user_id_chat_id_pk" PRIMARY KEY("user_id","chat_id")
);
--> statement-breakpoint
ALTER TABLE "chat_task_state" ADD CONSTRAINT "chat_task_state_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_task_state" ADD CONSTRAINT "chat_task_state_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_task_state_chatId_idx" ON "chat_task_state" USING btree ("chat_id");