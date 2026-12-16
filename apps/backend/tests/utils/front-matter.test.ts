import { afterEach, describe, expect, it } from 'vitest';

import { parseFrontMatter } from '../../src/utils/front-matter';

const evaluatedFlag = '__naoFrontMatterEvaluated';

describe('parseFrontMatter', () => {
	afterEach(() => {
		delete (globalThis as Record<string, unknown>)[evaluatedFlag];
	});

	it('reads the YAML header and the body', () => {
		expect(parseFrontMatter('---\nname: demo\ndescription: Demo skill\n---\n\nBody\n')).toEqual({
			data: { name: 'demo', description: 'Demo skill' },
			body: '\nBody\n',
		});
	});

	it.each(['js', 'javascript', ' JS'])('never evaluates a header fenced as ---%s', (language) => {
		const content = `---${language}\n{ name: (globalThis.${evaluatedFlag} = true, 'demo') }\n---\nBody\n`;

		expect(parseFrontMatter(content)).toEqual({ data: {}, body: content });
		expect((globalThis as Record<string, unknown>)[evaluatedFlag]).toBeUndefined();
	});

	it('rejects a header that is not valid YAML', () => {
		expect(() => parseFrontMatter('---\nname: broken\ndescription: NOTE: unquoted colon\n---\n')).toThrow('line 3');
	});
});
