// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_DATE_FORMAT_SETTINGS } from '@nao/shared/date';

import { GuestCodeForm, GuestStoryView } from '@/components/guest-story-page';

vi.mock('@/components/mcp-app/story-app-view', async () => {
	const { useInlinedMapBoundaries } = await import('@/contexts/inlined-map-boundaries');
	return {
		StoryAppView: function StoryAppView({ title }: { title: string }) {
			const regions = Object.keys(useInlinedMapBoundaries() ?? {}).join(', ');
			return <div>{regions ? `${title} with ${regions}` : title}</div>;
		},
	};
});
vi.mock('@/components/mcp-app/mcp-app-header', () => ({
	McpAppHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock('@/components/custom-story/custom-story-body', () => ({
	CustomStoryBody: () => <div>Custom story app</div>,
}));
vi.mock('@tanstack/react-query', () => ({
	useQuery: () => ({ data: { title: 'App', version: { number: 1 } }, isLoading: false, error: null }),
}));
vi.mock('@/main', () => ({
	trpc: {
		storyGuest: {
			getCustomVersion: { queryOptions: () => ({ queryKey: ['guest-custom'] }) },
		},
	},
}));

describe('GuestCodeForm', () => {
	afterEach(cleanup);

	it('does not email a code until the guest asks for one', () => {
		const onSend = vi.fn();
		render(
			<GuestCodeForm codeSent={false} isSending={false} isVerifying={false} onSend={onSend} onVerify={vi.fn()} />,
		);

		expect(screen.getByRole('button', { name: 'Email me a code' })).toBeTruthy();
		expect(screen.queryByLabelText('One-time code')).toBeNull();
		expect(onSend).not.toHaveBeenCalled();
	});

	it('emails a code when the guest clicks the button', () => {
		const onSend = vi.fn();
		render(
			<GuestCodeForm codeSent={false} isSending={false} isVerifying={false} onSend={onSend} onVerify={vi.fn()} />,
		);

		fireEvent.click(screen.getByRole('button', { name: 'Email me a code' }));
		expect(onSend).toHaveBeenCalledOnce();
	});
});

describe('GuestStoryView', () => {
	afterEach(cleanup);

	const storyFields = {
		storyId: 'story-1',
		queryData: null,
		mapBoundaries: {},
		theme: null,
		dateFormat: { ...DEFAULT_DATE_FORMAT_SETTINGS },
	};

	it('shows a classic story with the region shapes loaded for its maps', () => {
		const salesAreas = { geojson: { type: 'FeatureCollection' as const, features: [] }, joinProperties: ['code'] };
		render(
			<GuestStoryView
				access={{ guestId: 'guest-1' }}
				story={{
					...storyFields,
					mapBoundaries: { sales_areas: salesAreas },
					title: 'Board',
					format: 'classic',
					code: '# Board',
				}}
			/>,
		);
		expect(screen.getByText('Board with sales_areas')).toBeTruthy();
	});

	it('shows a custom story after the guest is verified', () => {
		render(
			<GuestStoryView
				access={{ guestId: 'guest-1' }}
				story={{ ...storyFields, title: 'App', format: 'custom', code: '' }}
			/>,
		);
		expect(screen.getByText('App')).toBeTruthy();
		expect(screen.getByText('Custom story app')).toBeTruthy();
	});
});
