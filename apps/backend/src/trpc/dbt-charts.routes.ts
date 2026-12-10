import { z } from 'zod/v4';

import { listBoardFilesAsViewer, renderBoardAsViewer } from '../services/dbt-charts.service';
import { cloudBillingProjectProcedure, projectProtectedProcedure } from './trpc';

const MAX_BOARD_LENGTH = 100_000;
const MAX_PATH_LENGTH = 1_000;

const boardSource = z.union([
	z.object({ board: z.string().min(1).max(MAX_BOARD_LENGTH) }),
	z.object({ path: z.string().min(1).max(MAX_PATH_LENGTH) }),
]);

export const dbtChartsRoutes = {
	/** The boards kept as files in the project, for the stories page. */
	listBoardFiles: projectProtectedProcedure.query(({ ctx }) => {
		return listBoardFilesAsViewer({ projectId: ctx.project.id, userId: ctx.user.id });
	}),

	/** A mutation although it only reads, like every procedure that runs SQL on the warehouse. */
	render: cloudBillingProjectProcedure
		.input(boardSource.and(z.object({ variables: z.record(z.string(), z.unknown()).optional() })))
		.mutation(({ input, ctx }) => {
			return renderBoardAsViewer(
				{ projectId: ctx.project.id, userId: ctx.user.id },
				{ ...input, format: 'html' },
			);
		}),
};
