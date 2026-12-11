/**
 * Removes the installed packages that the production code cannot reach.
 *
 * `npm ci --omit=dev` still installs the optional peers of production packages when the lockfile
 * holds them for development (better-auth lists vitest and drizzle-kit, which bring vite, tsx and
 * esbuild). This walks the dependency graph from the workspaces, skips optional peers, and deletes
 * every package of the lockfile that the walk does not reach.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ROOTS = process.argv.slice(2);
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
const reachable = new Set();

for (const root of ROOTS) {
	visit(root);
}

const unreachable = Object.keys(lock.packages).filter((path) => path.includes('node_modules/') && !reachable.has(path));
for (const path of unreachable) {
	rmSync(path, { recursive: true, force: true });
}
console.log(`Pruned ${unreachable.length} packages that production code cannot reach`);

function visit(packagePath) {
	if (reachable.has(packagePath)) {
		return;
	}
	reachable.add(packagePath);
	const entry = lock.packages[packagePath];
	if (entry?.link) {
		visit(entry.resolved);
		return;
	}
	for (const name of requiredDependencies(packagePath)) {
		const resolved = resolve(packagePath, name);
		if (resolved) {
			visit(resolved);
		}
	}
}

function requiredDependencies(packagePath) {
	const manifest = JSON.parse(readFileSync(join(packagePath, 'package.json'), 'utf8'));
	const optionalPeers = Object.entries(manifest.peerDependenciesMeta ?? {})
		.filter(([, meta]) => meta.optional)
		.map(([name]) => name);
	const requiredPeers = Object.keys(manifest.peerDependencies ?? {}).filter((name) => !optionalPeers.includes(name));
	return [
		...Object.keys(manifest.dependencies ?? {}),
		...Object.keys(manifest.optionalDependencies ?? {}),
		...requiredPeers,
	];
}

/** Resolves like Node: the closest `node_modules/<name>` up from the package. */
function resolve(fromPath, name) {
	for (let directory = fromPath; ; directory = dirname(directory)) {
		const candidate = join(directory === '.' ? '' : directory, 'node_modules', name);
		if (existsSync(candidate)) {
			return candidate;
		}
		if (directory === '.' || directory === '/') {
			return null;
		}
	}
}
