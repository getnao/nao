CREATE TABLE "shared_story_guest" (
	"id" text PRIMARY KEY NOT NULL,
	"shared_story_id" text NOT NULL,
	"email" text NOT NULL,
	"invited_by_user_id" text,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shared_story_guest_challenge" (
	"guest_id" text PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "story_public_link" (
	"story_id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"token" text NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "story_public_link_token_unique" UNIQUE("token")
);
--> statement-breakpoint
ALTER TABLE "shared_story_guest" ADD CONSTRAINT "shared_story_guest_shared_story_id_shared_story_id_fk" FOREIGN KEY ("shared_story_id") REFERENCES "public"."shared_story"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_story_guest" ADD CONSTRAINT "shared_story_guest_invited_by_user_id_user_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_story_guest_challenge" ADD CONSTRAINT "shared_story_guest_challenge_guest_id_shared_story_guest_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."shared_story_guest"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_public_link" ADD CONSTRAINT "story_public_link_story_id_story_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."story"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_public_link" ADD CONSTRAINT "story_public_link_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_public_link" ADD CONSTRAINT "story_public_link_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_story_guest_share_email_unique" ON "shared_story_guest" USING btree ("shared_story_id","email");