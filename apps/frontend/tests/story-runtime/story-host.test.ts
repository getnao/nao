// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	copyTable,
	exportTable,
	installGlobalErrorReporting,
	requestChartSettingsSave,
} from '@/story-runtime/story-host';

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

describe('requestChartSettingsSave', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('sends undefined settings as null, which removes the prop', () => {
		vi.useFakeTimers();
		const postMessage = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});

		void requestChartSettingsSave({
			block: { component: 'Chart', props: { type: 'waterfall' } },
			settings: undefined,
		}).catch(() => undefined);

		expect(postMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'nao-story:save-chart-settings', settings: null }),
			'*',
		);
	});
});

describe('table actions', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('sends display labels with copy and export requests', () => {
		const postMessage = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
		const columns = ['customer_id'];
		const rows = [{ customer_id: 1 }];
		const columnLabels = { customer_id: 'Customer ID' };

		copyTable(columns, rows, columnLabels);
		exportTable('csv', 'customers', columns, rows, columnLabels);

		expect(postMessage).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({ type: 'nao-story:copy-table', columns, columnLabels, rows }),
			'*',
		);
		expect(postMessage).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({ type: 'nao-story:export-table', columns, columnLabels, rows }),
			'*',
		);
	});
});
