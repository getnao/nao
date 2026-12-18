import { describe, expect, it } from 'vitest';

import { getEffectiveToolCallDensity, getRenderableUserGroupAccess } from '@/lib/effective-user-group-features';

const effectiveAccess = {
	features: {
		storyCreation: true,
		customStoryCreation: false,
		automationCreation: false,
		personalSkills: false,
		sqlEditor: false,
		storyGuestSharing: false,
	},
	toolCallDensityPolicy: {
		defaultDensity: 'compact' as const,
		canChange: true,
	},
};

const loadingSafeAccess = {
	features: {
		storyCreation: false,
		customStoryCreation: false,
		automationCreation: false,
		personalSkills: false,
		sqlEditor: false,
		storyGuestSharing: false,
	},
	toolCallDensityPolicy: {
		defaultDensity: 'detailed',
		canChange: false,
	},
};

describe('getRenderableUserGroupAccess', () => {
	it('returns effective access only when it is available', () => {
		expect(getRenderableUserGroupAccess(effectiveAccess, true)).toEqual(effectiveAccess);
	});

	it('denies features and locks density while loading or after an error', () => {
		expect(getRenderableUserGroupAccess(effectiveAccess, false)).toEqual(loadingSafeAccess);
	});

	it('uses loading-safe access when no project result exists', () => {
		expect(getRenderableUserGroupAccess(undefined, true)).toEqual(loadingSafeAccess);
	});

	it('enables classic story creation for the example project', () => {
		expect(getRenderableUserGroupAccess(undefined, false, true)).toEqual({
			features: {
				storyCreation: true,
				customStoryCreation: true,
				automationCreation: false,
				personalSkills: false,
				sqlEditor: false,
				storyGuestSharing: false,
			},
			toolCallDensityPolicy: {
				defaultDensity: 'detailed',
				canChange: false,
			},
		});
	});
});

describe('getEffectiveToolCallDensity', () => {
	it('uses a stored preference while unlocked', () => {
		expect(
			getEffectiveToolCallDensity('detailed', {
				defaultDensity: 'compact',
				canChange: true,
			}),
		).toBe('detailed');
	});

	it('uses the group default while unlocked without a stored preference', () => {
		expect(
			getEffectiveToolCallDensity(undefined, {
				defaultDensity: 'compact',
				canChange: true,
			}),
		).toBe('compact');
	});

	it('forces the group default while locked and restores the stored preference when unlocked', () => {
		const storedDensity = 'compact';
		expect(
			getEffectiveToolCallDensity(storedDensity, {
				defaultDensity: 'detailed',
				canChange: false,
			}),
		).toBe('detailed');
		expect(
			getEffectiveToolCallDensity(storedDensity, {
				defaultDensity: 'detailed',
				canChange: true,
			}),
		).toBe('compact');
	});
});
