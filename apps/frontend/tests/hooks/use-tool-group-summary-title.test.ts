// @vitest-environment jsdom

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { GroupablePart } from '@/types/ai';
import { useToolGroupSummaryTitle } from '@/hooks/use-tool-group-summary-title';

afterEach(cleanup);

const settledToolPart = (toolName: string, index: number): GroupablePart =>
	({
		type: `tool-${toolName}`,
		toolCallId: `${toolName}-${index}`,
		state: 'output-available',
		input: {},
		output: {},
	}) as unknown as GroupablePart;

describe('useToolGroupSummaryTitle', () => {
	it('counts the past chats searched and read in the explored group', () => {
		const parts = ['list', 'search_past_chats', 'search_past_chats', 'read_past_chat'].map(settledToolPart);

		const { result } = renderHook(() => useToolGroupSummaryTitle({ parts, isLoading: false, isExpanded: false }));

		expect(result.current).toBe('Explored 1 folder, 2 chat searches, 1 past chat');
	});
});
