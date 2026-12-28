UPDATE `story`
SET `updated_at` = (
	SELECT max(`story_version`.`created_at`) FROM `story_version` WHERE `story_version`.`story_id` = `story`.`id`
)
WHERE (
	SELECT max(`story_version`.`created_at`) FROM `story_version` WHERE `story_version`.`story_id` = `story`.`id`
) > `updated_at`;
