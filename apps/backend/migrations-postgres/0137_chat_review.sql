CREATE TABLE "chat_review" (
	"id" text PRIMARY KEY NOT NULL,
	"chat_id" text NOT NULL,
	"message_id" text NOT NULL,
	"requester_id" text NOT NULL,
	"request_note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"reviewer_id" text,
	"comment" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"reviewed_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "chat_review" ADD CONSTRAINT "chat_review_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_review" ADD CONSTRAINT "chat_review_message_id_chat_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."chat_message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_review" ADD CONSTRAINT "chat_review_requester_id_user_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_review" ADD CONSTRAINT "chat_review_reviewer_id_user_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_review_chatId_idx" ON "chat_review" USING btree ("chat_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_review_pending_message_idx" ON "chat_review" USING btree ("message_id") WHERE "chat_review"."status" = 'pending';