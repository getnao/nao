import { forgetUnusedAccountTokens } from '../services/account-token-storage.service';
import { DeferJobError, type JobHandler } from '../services/scheduler.service';
import { encryptStoredSecrets } from '../services/secret-encryption.service';

export const SECRET_ENCRYPTION_JOB_NAME = 'secrets.encrypt';

/** Longer than a rolling deploy keeps the previous version, which cannot read what this job encrypts. */
const MIN_UPTIME_SECONDS = 10 * 60;

export const secretEncryptionHandler: JobHandler = async () => {
	const remainingSeconds = MIN_UPTIME_SECONDS - process.uptime();
	if (remainingSeconds > 0) {
		throw new DeferJobError(new Date(Date.now() + remainingSeconds * 1000));
	}
	await forgetUnusedAccountTokens();
	await encryptStoredSecrets();
};
