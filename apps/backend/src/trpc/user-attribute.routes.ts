/* @license Enterprise */

import {
	USER_ATTRIBUTE_KINDS,
	USER_ATTRIBUTE_MAX_CLAIM_LENGTH,
	USER_ATTRIBUTE_MAX_DEFINITIONS,
	USER_ATTRIBUTE_MAX_VALUE_LENGTH,
	USER_ATTRIBUTE_MAX_VALUES,
	USER_ATTRIBUTE_SOURCES,
} from '@nao/shared';
import { z } from 'zod/v4';

import {
	getUserAttributeSettings,
	listMemberUserAttributes,
	previewUserAttributeClaim,
	saveUserAttributeDefinitions,
	setMemberUserAttributeOverride,
} from '../services/user-attribute.service';
import { adminProtectedProcedure } from './trpc';

const definitionsSchema = z.object({
	version: z.literal(1),
	attributes: z
		.array(
			z.object({
				name: z.string().max(63),
				kind: z.enum(USER_ATTRIBUTE_KINDS),
				source: z.enum(USER_ATTRIBUTE_SOURCES),
				claim: z.string().max(USER_ATTRIBUTE_MAX_CLAIM_LENGTH).optional(),
			}),
		)
		.max(USER_ATTRIBUTE_MAX_DEFINITIONS),
});

const overrideSchema = z.object({
	userId: z.string().min(1),
	name: z.string().max(63),
	values: z.array(z.string().max(USER_ATTRIBUTE_MAX_VALUE_LENGTH)).max(USER_ATTRIBUTE_MAX_VALUES).nullable(),
});

export const userAttributeRoutes = {
	settings: adminProtectedProcedure.query(({ ctx }) => getUserAttributeSettings(ctx.project.id)),

	saveDefinitions: adminProtectedProcedure
		.input(definitionsSchema)
		.mutation(({ ctx, input }) => saveUserAttributeDefinitions(ctx.project.id, input)),

	listForMember: adminProtectedProcedure
		.input(z.object({ userId: z.string().min(1) }))
		.query(({ ctx, input }) => listMemberUserAttributes(ctx.project.id, input.userId)),

	setOverride: adminProtectedProcedure
		.input(overrideSchema)
		.mutation(({ ctx, input }) =>
			setMemberUserAttributeOverride(ctx.project.id, input.userId, input.name, input.values),
		),

	previewClaim: adminProtectedProcedure
		.input(
			z.object({
				provider: z.enum(['oidc', 'microsoft']),
				claim: z.string().trim().min(1).max(USER_ATTRIBUTE_MAX_CLAIM_LENGTH),
			}),
		)
		.query(({ ctx, input }) => previewUserAttributeClaim(ctx.user.id, input.provider, input.claim)),
};
