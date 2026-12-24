// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubResizeObserver } from '../helpers/browser-stubs';
import type { McpServerStatus } from '@nao/shared';

import { McpConnectorsSubmenu, McpReconnectShortcut } from '@/components/mcp-connectors-menu';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

const mocks = vi.hoisted(() => ({
	mcp: { servers: [] as McpServerStatus[], refresh: vi.fn() },
	openMcpConnectPopup: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/main', () => ({ trpc: {} }));
vi.mock('@/contexts/mcp', () => ({ useMcpContext: () => mocks.mcp }));
vi.mock('@/hooks/use-is-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/lib/mcp-oauth', () => ({ openMcpConnectPopup: mocks.openMcpConnectPopup }));
vi.mock('@/components/mcp-server-icon', () => ({ McpServerIcon: () => null }));

const createServer = (overrides: Partial<McpServerStatus>): McpServerStatus => ({
	name: 'linear',
	transport: 'http',
	enabled: true,
	discovered: true,
	connectionOk: true,
	oauth: true,
	oauthConnected: false,
	oauthExpired: false,
	toolCount: 0,
	enabledToolCount: 0,
	tools: [],
	specPath: 'agent/mcps/linear',
	...overrides,
});

const openConnectors = () => {
	render(
		<DropdownMenu open>
			<DropdownMenuTrigger>Add</DropdownMenuTrigger>
			<DropdownMenuContent>
				<McpConnectorsSubmenu onDisconnect={vi.fn()} />
			</DropdownMenuContent>
		</DropdownMenu>,
	);
	fireEvent.click(screen.getByText('Connectors'));
};

beforeEach(() => {
	stubResizeObserver();
	mocks.openMcpConnectPopup.mockReset().mockResolvedValue({ connected: false, error: 'Popup blocked' });
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('McpConnectorsSubmenu', () => {
	it.each([
		['connected', { oauthConnected: true }, 'Connected'],
		['not responding', { oauth: false, error: 'refused' }, 'Not responding'],
	])('marks a server that is %s', (_state, overrides, label) => {
		mocks.mcp.servers = [createServer(overrides)];
		openConnectors();

		expect(screen.getAllByLabelText(/Connected|Not responding/).map((mark) => mark.ariaLabel)).toEqual([label]);
	});

	it("leaves out servers turned off or not granted by the user's groups", () => {
		mocks.mcp.servers = [
			createServer({}),
			createServer({ name: 'notion', enabled: false }),
			createServer({ name: 'github', usable: false }),
		];
		openConnectors();

		expect(screen.getByText('Linear')).toBeTruthy();
		expect(screen.queryByText('Notion')).toBeNull();
		expect(screen.queryByText('Github')).toBeNull();
	});

	it('says that a sign-in failed', async () => {
		mocks.mcp.servers = [createServer({})];
		openConnectors();

		fireEvent.click(screen.getByText('Connect'));

		expect(await screen.findByText('Failed, try again')).toBeTruthy();
		expect(screen.getByTitle('Popup blocked')).toBeTruthy();
	});
});

describe('McpReconnectShortcut', () => {
	it('only shows for an expired sign-in, and says when renewing it failed', async () => {
		mocks.mcp.servers = [createServer({})];
		const { rerender } = render(<McpReconnectShortcut />);
		expect(screen.queryByRole('button')).toBeNull();

		mocks.mcp.servers = [createServer({ oauthExpired: true })];
		rerender(<McpReconnectShortcut />);
		fireEvent.click(screen.getByText('Reconnect Linear'));

		expect(await screen.findByText('Sign-in failed, try again')).toBeTruthy();
	});
});
