import { z } from 'zod';

import { activeEffortSchema, llmSelectedModelSchema } from '../types/llm';
import { MAX_TEST_RUN_MODELS, MAX_TEST_RUN_THREADS } from '../types/test-run';

export const runModelsSchema = z
	.array(llmSelectedModelSchema.extend({ reasoningEfforts: z.array(activeEffortSchema).optional() }))
	.max(MAX_TEST_RUN_MODELS);

export const runThreadsSchema = z.number().int().min(1).max(MAX_TEST_RUN_THREADS);
