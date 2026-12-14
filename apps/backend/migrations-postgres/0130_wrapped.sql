CREATE TABLE "wrapped_deck" (
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"year" integer NOT NULL,
	"window_end" timestamp NOT NULL,
	"deck" jsonb NOT NULL,
	"summary" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "wrapped_deck_org_id_user_id_year_pk" PRIMARY KEY("org_id","user_id","year")
);
--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "wrapped_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "wrapped_deck" ADD CONSTRAINT "wrapped_deck_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wrapped_deck" ADD CONSTRAINT "wrapped_deck_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;