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
		{ name: 'new connections', hasProjectConfig: false, isOAuth: false, expected: 'oauth' },
		{ name: 'existing OAuth connections', hasProjectConfig: true, isOAuth: true, expected: 'oauth' },
		{ name: 'existing manual connections', hasProjectConfig: true, isOAuth: false, expected: 'manual' },
	] as const)('shows the $expected form for $name', ({ hasProjectConfig, isOAuth, expected }) => {
		render(<SlackForm {...props({ hasProjectConfig, isOAuth })} />);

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
		isOAuth: false,
		onSubmit: vi.fn(),
		onCancel: vi.fn(),
		isPending: false,
		...overrides,
	};
}
