// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';

import { getMcpAppAuthorizationHeader, setMcpAppSession, takeEntryCodeFromLocation } from '@/lib/mcp-app-session';

describe('MCP app session', () => {
	afterEach(() => {
		setMcpAppSession(null);
		window.history.replaceState(null, '', '/');
	});

	it('reads the entry code once and drops it from the address', () => {
		window.history.replaceState(null, '', '/app-view/stories/story-1?story_filter_status=completed#code=one-time');

		expect(takeEntryCodeFromLocation()).toBe('one-time');
		expect(window.location.href).toBe(
			'http://localhost:3000/app-view/stories/story-1?story_filter_status=completed',
		);
		expect(takeEntryCodeFromLocation()).toBeNull();
	});

	it('sends the token only while a session is open', () => {
		setMcpAppSession({ token: 'naoapp_token', viewer: { id: 'user-1', name: 'User', email: 'user@example.com' } });
		expect(getMcpAppAuthorizationHeader()).toEqual({ authorization: 'Bearer naoapp_token' });

		setMcpAppSession(null);
		expect(getMcpAppAuthorizationHeader()).toEqual({});
	});
});
