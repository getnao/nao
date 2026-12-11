import { createContext, useContext } from 'react';
import { useMemoObject } from '@/hooks/useMemoObject';

interface AssistantMessageContextValue {
	messageId?: string;
	isSettled: boolean;
	startedAt?: number;
	durationMs?: number;
}

const AssistantMessageContext = createContext<AssistantMessageContextValue | null>(null);

export const useAssistantMessage = () => {
	const context = useContext(AssistantMessageContext);
	if (!context) {
		throw new Error('useAssistantMessage must be used within a AssistantMessageProvider');
	}
	return context;
};

/** The id of the answer being rendered, or undefined outside one. */
export const useAssistantMessageId = (): string | undefined => useContext(AssistantMessageContext)?.messageId;

export const AssistantMessageProvider = ({
	children,
	messageId,
	isSettled,
	startedAt,
	durationMs,
}: {
	children: React.ReactNode;
	messageId?: string;
	isSettled: boolean;
	startedAt?: number;
	durationMs?: number;
}) => {
	return (
		<AssistantMessageContext.Provider value={useMemoObject({ messageId, isSettled, startedAt, durationMs })}>
			{children}
		</AssistantMessageContext.Provider>
	);
};
