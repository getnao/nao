import type { StreamTextTransform, TextStreamPart, ToolSet } from 'ai';

/**
 * `toUIMessageStream` hands a failed tool call to the same `onError` as a failed stream. Recording the
 * tool errors as they pass lets that handler tell a tool the agent recovers from apart from a broken run.
 */
export const collectToolErrors = <TOOLS extends ToolSet>(toolErrors: Set<unknown>): StreamTextTransform<TOOLS> => {
	return () =>
		new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
			transform(part, controller) {
				if (part.type === 'tool-error' || (part.type === 'tool-call' && part.invalid)) {
					toolErrors.add(part.error);
				}
				controller.enqueue(part);
			},
		});
};
