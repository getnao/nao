import { execFile, execFileSync } from 'node:child_process';

const GIT_TIMEOUT_MS = 5_000;

export interface AsyncGitOptions {
	cwd?: string;
	timeout?: number;
	maxBuffer?: number;
	env?: NodeJS.ProcessEnv;
}

export interface AsyncGitResult {
	stdout: Buffer;
	stderr: Buffer;
}

/** Runs `git` asynchronously without blocking the event loop and returns raw stdout/stderr buffers. */
export function execGitAsync(args: string[], options: AsyncGitOptions = {}): Promise<AsyncGitResult> {
	return new Promise((resolve, reject) => {
		execFile(
			'git',
			args,
			{
				cwd: options.cwd,
				timeout: options.timeout ?? GIT_TIMEOUT_MS,
				maxBuffer: options.maxBuffer,
				env: options.env,
				encoding: 'buffer',
			},
			(error, stdout, stderr) => {
				const stdoutBuf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '');
				const stderrBuf = Buffer.isBuffer(stderr) ? stderr : Buffer.from(stderr ?? '');
				if (error) {
					Object.assign(error, { stdout: stdoutBuf, stderr: stderrBuf });
					reject(error);
					return;
				}
				resolve({ stdout: stdoutBuf, stderr: stderrBuf });
			},
		);
	});
}

export async function runGitAsync(
	cwd: string,
	args: string[],
	timeout = GIT_TIMEOUT_MS,
	options: Omit<AsyncGitOptions, 'cwd' | 'timeout'> = {},
): Promise<Buffer> {
	try {
		const { stdout } = await execGitAsync(args, { ...options, cwd, timeout });
		return stdout;
	} catch (error) {
		throw toGitError(error);
	}
}

export function runGit(cwd: string, args: string[], timeout = GIT_TIMEOUT_MS, maxBuffer?: number): Buffer {
	try {
		return execFileSync('git', args, {
			cwd,
			stdio: 'pipe',
			timeout,
			maxBuffer,
		});
	} catch (error) {
		throw toGitError(error);
	}
}

export function tryRunGit(cwd: string, args: string[]): Buffer | null {
	try {
		return runGit(cwd, args);
	} catch {
		return null;
	}
}

export function toGitError(error: unknown): Error {
	const processError = error as NodeJS.ErrnoException & { stderr?: Buffer | string; killed?: boolean };
	if (processError.code === 'ENOENT') {
		return new Error('Git is not installed or is unavailable.');
	}
	if (processError.killed || processError.code === 'ETIMEDOUT') {
		return new Error('Git did not respond before the operation timed out.');
	}
	if (processError.code === 'ENOBUFS') {
		return new Error('Git output exceeded the allowed size.');
	}

	const stderr = processError.stderr?.toString().trim() ?? '';
	if (
		stderr.includes('does not have any commits yet') ||
		stderr.includes('ambiguous argument') ||
		stderr.includes('bad revision') ||
		stderr.includes('Not a valid object name HEAD') ||
		stderr.includes('unknown revision')
	) {
		return new Error('The context repository has no commits yet.');
	}
	if (stderr.includes('not a git repository')) {
		return new Error('The project folder is not inside a Git repository.');
	}

	return new Error(stderr || processError.message || 'Git operation failed.');
}
