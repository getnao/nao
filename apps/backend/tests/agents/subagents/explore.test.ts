import '../../../src/agents/tools';

import { writeFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

import { exploreSubagent } from '../../../src/agents/subagents/explore';
import { useTemporaryFolders } from '../../helpers/temporary-folders';
import { createToolContext } from '../../helpers/tool-context';

const RULES = [
	'Public rule',
	'{% if group("finance") %}',
	'Finance rule',
	'{% endif %}',
	'{% if group("sales") %}',
	'Sales rule',
	'{% endif %}',
	'',
].join('\n');

describe('exploreSubagent', () => {
	const createTemporaryFolder = useTemporaryFolders();

	it('only shows the rules of the groups the user belongs to', () => {
		const projectFolder = createTemporaryFolder('nao-explore-subagent-');
		writeFileSync(join(projectFolder, 'RULES.md'), RULES);

		const systemPrompt = exploreSubagent.systemPrompt(
			createToolContext({ projectFolder, userRulesGroupAccess: { enforced: true, groupNames: ['sales'] } }),
		);

		expect(systemPrompt).toContain('Public rule');
		expect(systemPrompt).toContain('Sales rule');
		expect(systemPrompt).not.toContain('Finance rule');
	});
});
