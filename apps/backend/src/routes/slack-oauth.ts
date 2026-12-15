import type { App } from '../app';
import { getSession } from '../auth';
import * as projectQueries from '../queries/project.queries';
import { getProjectSlackConfig } from '../queries/project-slack-config.queries';
import {
	buildSlackOAuthAuthorizationUrl,
	exchangeSlackOAuthCode,
	installSlackWorkspace,
	SlackManualConnectionExistsError,
	SlackProjectAlreadyConnectedError,
	SlackWorkspaceAlreadyConnectedError,
	verifySlackOAuthState,
} from '../services/slack-oauth.service';
import { convertHeaders } from '../utils/utils';

export async function slackOAuthRoutes(app: App): Promise<void> {
	app.get('/install', async (request, reply) => {
		const session = await getSession(convertHeaders(request.headers));
		if (!session?.user) {
			return reply.redirect('/settings/project/integrations/slack?slack=unauthorized');
		}
		if (session.twoFactorSetupRequired) {
			return reply.redirect('/settings/project/integrations/slack?slack=two_factor_required');
		}

		request.actorUserId = session.user.id;
		const { projectId } = request.query as { projectId?: string };
		if (!projectId) {
			return reply.redirect('/settings/project/integrations/slack?slack=missing_project');
		}

		try {
			const role = await projectQueries.getUserRoleInProject(projectId, session.user.id);

			if (role !== 'admin') {
				return reply.redirect('/settings/project/integrations/slack?slack=forbidden');
			}

			const existingConfig = await getProjectSlackConfig(projectId);
			if (existingConfig && !existingConfig.isOAuth) {
				return reply.redirect('/settings/project/integrations/slack?slack=manual_connection_exists');
			}

			const authorizationUrl = buildSlackOAuthAuthorizationUrl(projectId, session.user.id);

			return reply.redirect(authorizationUrl);
		} catch {
			return reply.redirect('/settings/project/integrations/slack?slack=error');
		}
	});
	app.get('/callback', { logLevel: 'silent' }, async (request, reply) => {
		const { code, state, error } = request.query as {
			code: string;
			state: string;
			error: string;
		};

		if (error || !code || !state) {
			return reply.redirect('/settings/project/integrations/slack?slack=error');
		}

		const session = await getSession(convertHeaders(request.headers));
		if (!session?.user) {
			return reply.redirect('/settings/project/integrations/slack?slack=unauthorized');
		}
		if (session.twoFactorSetupRequired) {
			return reply.redirect('/settings/project/integrations/slack?slack=two_factor_required');
		}

		request.actorUserId = session.user.id;

		try {
			const verifiedState = await verifySlackOAuthState(state, session.user.id);

			const role = await projectQueries.getUserRoleInProject(verifiedState.projectId, session.user.id);

			if (role !== 'admin') {
				return reply.redirect('/settings/project/integrations/slack?slack=forbidden');
			}

			const access = await exchangeSlackOAuthCode(code);

			await installSlackWorkspace({
				projectId: verifiedState.projectId,
				teamId: access.teamId,
				teamName: access.teamName,
				enterpriseId: access.enterpriseId,
				botUserId: access.botUserId,
				encryptedBotToken: access.botToken,
				scopes: access.scopes,
				installedByUserId: session.user.id,
			});

			return reply.redirect(
				`/settings/project/integrations/slack?slack=connected&projectId=${encodeURIComponent(verifiedState.projectId)}`,
			);
		} catch (error) {
			if (error instanceof SlackManualConnectionExistsError) {
				return reply.redirect('/settings/project/integrations/slack?slack=manual_connection_exists');
			}
			if (error instanceof SlackProjectAlreadyConnectedError) {
				return reply.redirect('/settings/project/integrations/slack?slack=project_already_connected');
			}
			if (error instanceof SlackWorkspaceAlreadyConnectedError) {
				return reply.redirect('/settings/project/integrations/slack?slack=workspace_already_connected');
			}
			return reply.redirect('/settings/project/integrations/slack?slack=error');
		}
	});
}
