/** A case-insensitive `like` pattern matching `term` anywhere, to compare against `lower(column)` with `escape '\\'`. */
export function toContainsLikePattern(term: string): string {
	const escaped = term.toLowerCase().replace(/[%_\\]/g, '\\$&');
	return `%${escaped}%`;
}
