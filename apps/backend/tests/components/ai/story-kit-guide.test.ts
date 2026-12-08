import { describe, expect, it } from 'vitest';

import { renderStoryKitGuide } from '../../../src/components/ai/story-kit-guide';

describe('renderStoryKitGuide', () => {
	it('puts Block + queryId and one query per visual first', () => {
		const guide = renderStoryKitGuide();

		expect(guide.indexOf('Every visual needs its own queryId')).toBeGreaterThan(-1);
		expect(guide.indexOf('Every visual needs its own queryId')).toBeLessThan(guide.indexOf('Imports are limited'));
		expect(guide).toContain('<Block kind="chart|table|kpi" queryId={…} title description>');
		expect(guide).toContain('One query per visual');
		expect(guide).toContain('Never ship a plain Recharts chart');
	});
});
