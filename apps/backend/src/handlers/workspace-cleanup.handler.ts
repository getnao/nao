import { cleanupExpiredWorkspaces } from '../queries/organization.queries';
import type { JobHandler } from '../services/scheduler.service';

export const WORKSPACE_CLEANUP_JOB_NAME = 'workspace.cleanup';

export const workspaceCleanupHandler: JobHandler = async () => {
	await cleanupExpiredWorkspaces();
};
