import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { UserGroupFeature } from '@nao/shared';

import type { EffectiveUserGroupAccess } from '@/lib/effective-user-group-features';
import { useIsCloud } from '@/hooks/use-nao-mode';
import { getActiveProjectId } from '@/lib/active-project';
import { getRenderableUserGroupAccess } from '@/lib/effective-user-group-features';
import { trpc } from '@/main';
import { useOptionalAgentContext } from '@/contexts/agent.provider';

export function useEffectiveUserGroupFeatures() {
	const project = useQuery(trpc.project.getCurrent.queryOptions());
	const isCloud = useIsCloud();
	const activeProjectId = getActiveProjectId();
	const hasCurrentProject = Boolean(project.data?.id) && (!activeProjectId || project.data?.id === activeProjectId);
	const isOnboarding = useOptionalAgentContext()?.mode === 'onboarding';
	const isExampleProject = isCloud && project.isSuccess && project.data === null && !isOnboarding;
	const query = useQuery({
		...trpc.userGroup.effectiveAccess.queryOptions(),
		enabled: hasCurrentProject,
	});
	const isLoading = project.isPending || (hasCurrentProject && query.isPending);
	const isError = project.isError || query.isError;
	const access = getRenderableUserGroupAccess(
		query.data as EffectiveUserGroupAccess | undefined,
		hasCurrentProject && !isLoading && !isError,
		isExampleProject,
	);
	const { features, toolCallDensityPolicy } = access;
	const isFeatureEnabled = useCallback((feature: UserGroupFeature) => features[feature], [features]);

	return {
		features,
		storyCreationEnabled: features.storyCreation,
		customStoryCreationEnabled: features.customStoryCreation,
		automationCreationEnabled: features.automationCreation,
		personalSkillsEnabled: features.personalSkills,
		sqlEditorEnabled: features.sqlEditor,
		toolCallDensityPolicy,
		isFeatureEnabled,
		isLoading,
		isError,
	};
}
