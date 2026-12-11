ALTER TABLE "project_warehouse_credentials" ADD COLUMN "connection_name" text;--> statement-breakpoint
UPDATE "project_warehouse_credentials" SET "connection_name" = "provider";--> statement-breakpoint
ALTER TABLE "project_warehouse_credentials" ALTER COLUMN "connection_name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "project_warehouse_credentials" DROP CONSTRAINT "project_warehouse_credentials_pkey";--> statement-breakpoint
ALTER TABLE "project_warehouse_credentials" ADD CONSTRAINT "project_warehouse_credentials_project_id_connection_name_pk" PRIMARY KEY("project_id","connection_name");