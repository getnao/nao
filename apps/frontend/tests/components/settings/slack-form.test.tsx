// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SlackFormProps } from '@/components/settings/slack-form';

import { SlackForm } from '@/components/settings/slack-form';

vi.mock('@/hooks/use-nao-mode', () => ({
	useIsCloud: () => true,
}));

afterEach(cleanup);

describe('SlackForm', () => {
	it.each([
		{ name: 'new connections', hasProjectConfig: false, hasManualConfig: false, expected: 'oauth' },
		{
			name: 'OAuth connections without manual credentials',
			hasProjectConfig: true,
			hasManualConfig: false,
			expected: 'oauth',
		},
		{
			name: 'OAuth connections with manual credentials',
			hasProjectConfig: true,
			hasManualConfig: true,
			expected: 'manual',
		},
		{ name: 'manual connections', hasProjectConfig: true, hasManualConfig: true, expected: 'manual' },
	] as const)('shows the $expected form for $name', ({ hasProjectConfig, hasManualConfig, expected }) => {
		render(<SlackForm {...props({ hasProjectConfig, hasManualConfig })} />);

		if (expected === 'oauth') {
			expect(screen.getByRole('link', { name: /connect to slack/i })).toBeTruthy();
			expect(screen.queryByLabelText('Bot Token')).toBeNull();
		} else {
			expect(screen.getByLabelText('Bot Token')).toBeTruthy();
			expect(screen.queryByRole('link', { name: /connect to slack/i })).toBeNull();
		}
	});
});

function props(overrides: Partial<SlackFormProps>): SlackFormProps {
	return {
		webhookUrl: 'https://nao.test/api/webhooks/slack/project-1',
		oauthInstallUrl: 'https://nao.test/api/slack/oauth/install?projectId=project-1',
		hasProjectConfig: false,
		hasManualConfig: false,
		onSubmit: vi.fn(),
		onCancel: vi.fn(),
		isPending: false,
		...overrides,
	};
}
