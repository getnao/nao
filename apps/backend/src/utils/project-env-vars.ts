import type { DBProject } from '../db/abstractSchema';
import { openSecrets } from './secret-vault';

/** The project's variables with their values decrypted. */
export function openProjectEnvVars({
	id,
	envVars,
}: Pick<DBProject, 'id' | 'envVars'>): Promise<Record<string, string>> {
	return openSecrets({ projectId: id }, envVars ?? {});
}
