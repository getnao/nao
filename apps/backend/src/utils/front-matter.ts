import { getContextFileBody, getContextFileFrontMatter } from '@nao/shared/context-file-header';
import { parse } from 'yaml';

export interface FrontMatter {
	data: Record<string, unknown>;
	body: string;
}

/** Only a YAML header is read, so a project file can never make its front matter run as code. */
export function parseFrontMatter(content: string): FrontMatter {
	const header = getContextFileFrontMatter(content);
	const data: unknown = header ? parseHeader(header) : null;
	return { data: isPlainObject(data) ? data : {}, body: getContextFileBody(content) };
}

/** The opening `---` line is put back as a blank line, so a YAML error names its line in the file. */
function parseHeader(header: string): unknown {
	return parse(`\n${header}`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
