// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

import { installGlobalErrorReporting } from '@/story-runtime/story-host';

describe('story host error reporting', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('reports console errors once without duplicating reportError calls', () => {
		const postMessage = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const restore = installGlobalErrorReporting();

		try {
			console.error('broken', { queryId: 'query_1' });
			expect(postMessage).toHaveBeenCalledOnce();
			expect(postMessage).toHaveBeenLastCalledWith(
				expect.objectContaining({
					type: 'nao-story:error',
					message: 'broken {"queryId":"query_1"}',
					source: 'console',
				}),
				'*',
			);

			postMessage.mockClear();
			console.error('Failed to load', new Error('Query timed out'), { cause: new TypeError('bad row') });
			expect(postMessage).toHaveBeenLastCalledWith(
				expect.objectContaining({
					message: 'Failed to load Error: Query timed out {"cause":"TypeError: bad row"}',
				}),
				'*',
			);

			postMessage.mockClear();
			window.reportError(new Error('runtime boom'));
			expect(postMessage).toHaveBeenCalledOnce();
			expect(postMessage).toHaveBeenLastCalledWith(
				expect.objectContaining({
					type: 'nao-story:error',
					message: 'runtime boom',
					source: 'runtime',
				}),
				'*',
			);

			postMessage.mockClear();
			console.error(
				'%o\n\n%s\n\n%s\n',
				{},
				'The above error occurred in the <MonthlyValues> component.',
				'React will try to recreate this component tree.',
			);
			expect(postMessage).not.toHaveBeenCalled();
		} finally {
			restore();
		}
	});
});
