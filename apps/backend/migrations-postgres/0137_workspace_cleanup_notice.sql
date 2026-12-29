CREATE TABLE "workspace_cleanup_notice" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"deadline_at" timestamp NOT NULL,
	"cancelled_at" timestamp,
	CONSTRAINT "workspace_cleanup_notice_org_id_unique" UNIQUE("org_id")
);
--> statement-breakpoint
ALTER TABLE "workspace_cleanup_notice" ADD CONSTRAINT "workspace_cleanup_notice_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;