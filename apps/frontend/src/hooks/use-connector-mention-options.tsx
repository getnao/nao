import { toConnectorMentionId } from '@nao/shared';
import { useEffect, useMemo, useState } from 'react';
import type { McpServerStatus } from '@nao/shared';
import type { MentionOption } from 'prompt-mentions';
import McpIcon from '@/components/icons/model-context-protocol.svg';
import { useMcpContext } from '@/contexts/mcp';
import { findFavicon } from '@/lib/favicon';
import { getMcpConnectionName, isMcpSignInExpired, needsMcpSignIn } from '@/lib/mcp-connection';
import { cn } from '@/lib/utils';

/** Up to this many connectors are listed directly in the `@` menu, where users discover them; more get a submenu. */
const MAX_LISTED_CONNECTORS = 5;

const NO_CONNECTORS: McpServerStatus[] = [];

/** The connectors a message can mention with `@`, to point nao at one of them. */
export function useConnectorMentionOptions(enabled: boolean): {
	browseConnectors: MentionOption[];
	connectors: MentionOption[];
} {
	const { servers = NO_CONNECTORS } = useMcpContext();
	const favicons = useFavicons(enabled ? servers : NO_CONNECTORS);

	return useMemo(() => {
		const connectors = enabled
			? servers
					.filter((server) => server.enabled)
					.map((server) => toConnectorOption(server, favicons[server.name]))
			: [];
		if (connectors.length === 0) {
			return { connectors, browseConnectors: [] };
		}
		const browseConnectors: MentionOption[] =
			connectors.length > MAX_LISTED_CONNECTORS
				? [
						{
							id: '__connectors__',
							label: 'Connectors',
							icon: <McpIcon className='size-4' />,
							children: connectors,
						},
					]
				: [{ id: '__connectors_title__', label: 'Connectors', type: 'title' }, ...connectors];
		return { connectors, browseConnectors };
	}, [enabled, servers, favicons]);
}

function toConnectorOption(server: McpServerStatus, favicon: string | null | undefined): MentionOption {
	const needsSignIn = needsMcpSignIn(server);
	const isExpired = isMcpSignInExpired(server);
	return {
		id: toConnectorMentionId(server.name),
		label: getMcpConnectionName(server.name),
		labelRight: needsSignIn ? (isExpired ? 'Reconnect' : 'Connect') : undefined,
		icon: (
			<span className={cn('connector-mention-icon', isExpired && 'connector-mention-expired')}>
				{favicon ? (
					<img src={favicon} alt='' className='size-4 rounded-[3px]' />
				) : (
					<McpIcon className='size-4' />
				)}
			</span>
		),
	};
}

/** Pills are drawn outside of React, where an image cannot fall back to the next candidate, so icons are found first. */
function useFavicons(servers: McpServerStatus[]): Record<string, string | null> {
	const [favicons, setFavicons] = useState<Record<string, string | null>>({});
	useEffect(() => {
		let isStale = false;
		void Promise.all(servers.map(async ({ name, url }) => [name, await findFavicon(url)] as const)).then(
			(entries) => !isStale && setFavicons(Object.fromEntries(entries)),
		);
		return () => {
			isStale = true;
		};
	}, [servers]);
	return favicons;
}
