import { beforeEach, describe, expect, it, vi } from 'vitest';

import { restoreProcessEnvAfterEach } from '../helpers/process-env-snapshot';

const config = {
	issuer: 'https://auth.example.com/agents',
	jwksUrl: 'https://auth.example.com/agents/jwks',
	audience: 'https://nao.example.com/mcp',
	subjects: { 'reporting-agent': { userId: 'local-user-id', projectId: 'project-id' } },
};

describe('MCP_SERVICE_AUTH', () => {
	restoreProcessEnvAfterEach({
		unset: ['MCP_SERVICE_AUTH'],
		afterRestore: () => {
			vi.resetModules();
			vi.restoreAllMocks();
		},
	});

	beforeEach(() => {
		vi.resetModules();
	});

	it('is disabled when unset', async () => {
		const { env } = await import('../../src/env');
		expect(env.MCP_SERVICE_AUTH).toBeUndefined();
	});

	it('parses a trusted issuer and its project bindings', async () => {
		process.env.MCP_SERVICE_AUTH = JSON.stringify(config);
		const { env } = await import('../../src/env');
		expect(env.MCP_SERVICE_AUTH).toEqual(config);
	});

	it.each([
		{ name: 'malformed JSON', value: '{', path: 'MCP_SERVICE_AUTH' },
		{
			name: 'an HTTP issuer',
			value: { ...config, issuer: 'http://auth.example.com' },
			path: 'MCP_SERVICE_AUTH.issuer',
		},
		{
			name: 'an HTTP key URL',
			value: { ...config, jwksUrl: 'http://auth.example.com/jwks' },
			path: 'MCP_SERVICE_AUTH.jwksUrl',
		},
		{ name: 'an empty subject map', value: { ...config, subjects: {} }, path: 'MCP_SERVICE_AUTH.subjects' },
		{ name: 'an unknown setting', value: { ...config, projectId: 'project-id' }, path: 'MCP_SERVICE_AUTH' },
	])('rejects $name at startup', async ({ value, path }) => {
		process.env.MCP_SERVICE_AUTH = typeof value === 'string' ? value : JSON.stringify(value);
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
			throw new Error('Invalid environment');
		});

		await expect(import('../../src/env')).rejects.toThrow('Invalid environment');
		expect(exit).toHaveBeenCalledWith(1);
		expect(error).toHaveBeenCalledWith(expect.stringContaining(`${path}: `));
	});
});
