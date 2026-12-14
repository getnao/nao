// @vitest-environment jsdom

import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BrandingState } from '@/hooks/use-branding';
import { McpServerIcon } from '@/components/mcp-server-icon';

const mocks = vi.hoisted(() => ({ branding: {} as BrandingState }));

vi.mock('@/main', () => ({ trpc: {} }));
vi.mock('@/contexts/mcp', () => ({ useMcpContext: () => ({ servers: [] }) }));
vi.mock('@/hooks/use-branding', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useBranding: () => mocks.branding,
}));

const branding = (overrides: Partial<BrandingState>): BrandingState => ({
	enabled: true,
	appName: 'Acme AI',
	tabTitle: null,
	brandColor: null,
	hasLogo: false,
	hasFavicon: false,
	updatedAt: 7,
	...overrides,
});

const renderInternalIcon = (state: BrandingState) => {
	mocks.branding = state;
	return render(<McpServerIcon server='nao__internal' />).container;
};

afterEach(() => {
	cleanup();
});

describe('McpServerIcon for nao own server', () => {
	it.each([
		['the favicon over the logo', branding({ hasFavicon: true, hasLogo: true }), '/branding/favicon?v=7'],
		['the logo without a favicon', branding({ hasLogo: true }), '/branding/logo?v=7'],
		['no brand image when branding is off', branding({ enabled: false, hasFavicon: true }), null],
		['no brand image when none is set', branding({}), null],
	])('shows %s', (_case, state, source) => {
		const container = renderInternalIcon(state);

		expect(container.querySelector('img')?.getAttribute('src') ?? null).toBe(source);
		expect(container.querySelector('svg') !== null).toBe(source === null);
	});

	it('falls through to the logo, then the nao logo, when brand images fail to load', () => {
		const container = renderInternalIcon(branding({ hasFavicon: true, hasLogo: true }));

		fireEvent.error(container.querySelector('img')!);
		expect(container.querySelector('img')?.getAttribute('src')).toBe('/branding/logo?v=7');

		fireEvent.error(container.querySelector('img')!);
		expect(container.querySelector('img')).toBeNull();
		expect(container.querySelector('svg')).not.toBeNull();
	});

	it.each([
		['takes the brand color', branding({ brandColor: '#ff0000' }), '#ff0000'],
		['keeps its own colors when branding is off', branding({ enabled: false, brandColor: '#ff0000' }), ''],
	])('nao logo %s', (_case, state, color) => {
		const container = renderInternalIcon(state);

		expect(container.querySelector('svg')!.style.getPropertyValue('--brand-logo')).toBe(color);
	});
});
