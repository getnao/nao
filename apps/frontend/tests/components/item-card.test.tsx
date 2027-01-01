// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { CertifiedBadge, GridCardFooter } from '@/components/item-card';
import { TooltipProvider } from '@/components/ui/tooltip';

describe('GridCardFooter', () => {
	afterEach(() => {
		cleanup();
	});

	it('shows the title badge right after the title', () => {
		render(
			<TooltipProvider>
				<GridCardFooter
					title='Revenue overview'
					titleBadge={<CertifiedBadge certifiedByName='Alice' />}
					subtitle='Alice'
				/>
			</TooltipProvider>,
		);

		const title = screen.getByText('Revenue overview');
		const badgeLabel = screen.getByText('Certified');
		expect(title.nextElementSibling).toBe(badgeLabel.parentElement);
		expect(badgeLabel).toHaveProperty('className', 'sr-only');
	});
});
