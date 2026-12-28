UPDATE "story"
SET "updated_at" = "latest_version"."created_at"
FROM (
	SELECT "story_id", max("created_at") AS "created_at" FROM "story_version" GROUP BY "story_id"
) AS "latest_version"
WHERE "latest_version"."story_id" = "story"."id"
	AND "latest_version"."created_at" > "story"."updated_at";
