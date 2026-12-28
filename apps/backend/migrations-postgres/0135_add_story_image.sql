CREATE TABLE "story_image" (
	"story_id" text NOT NULL,
	"image_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "story_image_story_id_image_id_pk" PRIMARY KEY("story_id","image_id")
);
--> statement-breakpoint
ALTER TABLE "story_image" ADD CONSTRAINT "story_image_story_id_story_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."story"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_image" ADD CONSTRAINT "story_image_image_id_message_image_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."message_image"("id") ON DELETE cascade ON UPDATE no action;