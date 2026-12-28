import { USER_GROUP_FEATURE_DEFINITIONS } from '@nao/shared';
import { useQuery } from '@tanstack/react-query';
import type { UserGroupFeature, UserGroupFeatureDefinition } from '@nao/shared';

import { useCustomStoriesEnabled } from '@/hooks/use-custom-stories-enabled';
import { useLicenseFeatures } from '@/hooks/use-license';
import { trpc } from '@/main';

/**
 * The features this instance offers: the beta ones only appear while the instance has them enabled, and guest sharing
 * by email only with an Enterprise license.
 */
export function useOfferedUserGroupFeatures(): ReadonlyArray<UserGroupFeatureDefinition> {
	const config = useQuery(trpc.system.getPublicConfig.queryOptions());
	const licenseFeatures = useLicenseFeatures();
	const isOffered: Partial<Record<UserGroupFeature, boolean>> = {
		customStoryCreation: useCustomStoriesEnabled(),
		sqlEditor: config.data?.betaSqlEditorEnabled === true,
		storyGuestSharing: licenseFeatures.data?.['row-level-security'] === true,
	};
	return USER_GROUP_FEATURE_DEFINITIONS.filter((feature) => isOffered[feature.key] ?? true);
}
