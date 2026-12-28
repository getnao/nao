// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';

import {
	getMcpAppAuthorizationHeader,
	getMcpAppProjectId,
	setMcpAppSession,
	takeEntryFromLocation,
} from '@/lib/mcp-app-session';

describe('MCP app session', () => {
	afterEach(() => {
		setMcpAppSession(null);
		window.history.replaceState(null, '', '/');
	});

	it('reads the entry code once and drops it from the address', () => {
		window.history.replaceState(null, '', '/app-view/stories/story-1?story_filter_status=completed#code=one-time');

		expect(takeEntryFromLocation()).toEqual({ code: 'one-time', host: { canAsk: false, canDownload: false } });
		expect(window.location.href).toBe(
			'http://localhost:3000/app-view/stories/story-1?story_filter_status=completed',
		);
		expect(takeEntryFromLocation().code).toBeNull();
	});

	it('learns from the fragment what the host lets the page do', () => {
		window.history.replaceState(null, '', '/app-view/stories/story-1#code=one-time&ask=1&download=1');

		expect(takeEntryFromLocation()).toEqual({ code: 'one-time', host: { canAsk: true, canDownload: true } });
	});

	it('sends the token and names its project only while a session is open', () => {
		setMcpAppSession({
			token: 'naoapp_token',
			viewer: { id: 'user-1', name: 'User', email: 'user@example.com' },
			projectId: 'project-1',
			host: { canAsk: false, canDownload: false },
		});
		expect(getMcpAppAuthorizationHeader()).toEqual({ authorization: 'Bearer naoapp_token' });
		expect(getMcpAppProjectId()).toBe('project-1');

		setMcpAppSession(null);
		expect(getMcpAppAuthorizationHeader()).toEqual({});
		expect(getMcpAppProjectId()).toBeNull();
	});
});
