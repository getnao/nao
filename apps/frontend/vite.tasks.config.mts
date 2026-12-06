import { mergeConfig } from 'vite';
import baseConfig from './vite.config';

const target = 'http://localhost:5015';
const plugins = (baseConfig.plugins ?? []).flat().filter((plugin) => {
	const name = plugin && typeof plugin === 'object' && 'name' in plugin ? String(plugin.name) : '';
	return !name.includes('devtools');
});

export default mergeConfig(
	{ ...baseConfig, plugins, server: {} },
	{
		server: {
			port: 3031,
			strictPort: true,
			proxy: Object.fromEntries(['/api', '/mcp', '/.well-known', '/i/', '/c/', '/branding/'].map((path) => [path, { target }])),
		},
	},
);
