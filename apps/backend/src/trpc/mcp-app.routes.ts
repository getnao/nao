import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import { exchangeMcpAppEntryCode } from '../services/mcp-app-session.service';
import { publicProcedure } from './trpc';

export const mcpAppRoutes = {
	exchangeEntryCode: publicProcedure
		.input(z.object({ code: z.string().min(1).max(128) }))
		.mutation(async ({ input }) => {
			const session = await exchangeMcpAppEntryCode(input.code);
			if (!session) {
				throw new TRPCError({
					code: 'UNAUTHORIZED',
					message: 'This link has expired. Open nao again from the conversation.',
				});
			}
			return session;
		}),
};
