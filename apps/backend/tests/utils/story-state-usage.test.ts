import { describe, expect, it } from 'vitest';

import { storyHasLocalState } from '../../src/utils/story-state-usage';

const APP = { path: 'app.jsx', content: 'const [open, setOpen] = useState(false);' };

describe('storyHasLocalState', () => {
	it.each([
		['no manifest', [APP], true],
		['a manifest without the flag', [{ path: 'nao.json', content: '{ "entry": "app.jsx" }' }, APP], true],
		['an invalid manifest', [{ path: 'nao.json', content: '{ "rememberState": false' }, APP], true],
		['"rememberState": false', [{ path: 'nao.json', content: '{ "rememberState": false }' }, APP], false],
	])('reports local state with %s', (_case, files, expected) => {
		expect(storyHasLocalState(files)).toBe(expected);
	});
});
