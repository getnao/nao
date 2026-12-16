import { isCloud } from '../env';
import * as logQueries from '../queries/log.queries';
import { LOG_EXPORT_MAX_ENTRIES, logExportFilterSchema, logFilterSchema } from '../types/log';
import { adminProtectedProcedure } from './trpc';

export const logRoutes = {
	listLogs: adminProtectedProcedure.input(logFilterSchema).query(async ({ ctx, input }) => {
		// Project-less logs (HTTP requests, system errors) belong to no tenant: on cloud they would leak across organizations.
		return logQueries.listLogs(ctx.project.id, input, { includeProjectlessLogs: !isCloud });
	}),

	exportLogs: adminProtectedProcedure.input(logExportFilterSchema).query(async ({ ctx, input }) => {
		const logs = await logQueries.listLogs(
			ctx.project.id,
			{ ...input, limit: LOG_EXPORT_MAX_ENTRIES },
			{ includeProjectlessLogs: !isCloud },
		);
		return logs.reverse();
	}),
};
