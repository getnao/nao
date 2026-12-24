const CREDENTIALED_URL_PATTERN = /:\/\/[^/\s@]+@/g;
const BEARER_TOKEN_PATTERN = /\b(Bearer\s+)[^\s,;]+/gi;
const SECRET_ASSIGNMENT_PATTERN =
	/\b([\w-]*?(?:password|pwd|secret|token|api[_-]?key|private[_-]?key))(["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;]+)/gi;

export function redactCredentialedUrls(value: string): string {
	return value.replace(CREDENTIALED_URL_PATTERN, '://***@');
}

export function redactSecrets(value: string): string {
	return redactCredentialedUrls(value)
		.replace(BEARER_TOKEN_PATTERN, '$1***')
		.replace(SECRET_ASSIGNMENT_PATTERN, (_match, key: string, separator: string, secret: string) => {
			const quote = secret[0] === '"' || secret[0] === "'" ? secret[0] : '';
			return `${key}${separator}${quote}***${quote}`;
		});
}
