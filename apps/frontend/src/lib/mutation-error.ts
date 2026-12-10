export function getMutationErrorMessage(err: unknown): string {
	if (err instanceof Error && err.message) {
		return err.message;
	}
	if (err && typeof err === 'object' && 'shape' in err) {
		const shape = (err as { shape?: { message?: string } }).shape;
		if (shape?.message) {
			return shape.message;
		}
	}
	return 'Failed to run query';
}
