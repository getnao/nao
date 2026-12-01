import { z } from 'zod/v4';

import { renderBoardAsViewer } from '../services/dbt-charts.service';
import { cloudBillingProjectProcedure } from './trpc';

const MAX_BOARD_LENGTH = 100_000;

export const dbtChartsRoutes = {
	/** A mutation although it only reads, like every procedure that runs SQL on the warehouse. */
	render: cloudBillingProjectProcedure
		.input(
			z.object({
				board: z.string().min(1).max(MAX_BOARD_LENGTH),
				variables: z.record(z.string(), z.unknown()).optional(),
			}),
		)
		.mutation(({ input, ctx }) => {
			return renderBoardAsViewer(
				{ projectId: ctx.project.id, userId: ctx.user.id },
				{ ...input, format: 'html' },
			);
		}),
};
