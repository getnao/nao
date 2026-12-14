import { createContext, useContext } from 'react';
import { useMemoObject } from '@/hooks/useMemoObject';

interface AssistantMessageContextValue {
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

export const AssistantMessageProvider = ({
	children,
	isSettled,
	startedAt,
	durationMs,
}: {
	children: React.ReactNode;
	isSettled: boolean;
	startedAt?: number;
	durationMs?: number;
}) => {
	return (
		<AssistantMessageContext.Provider value={useMemoObject({ isSettled, startedAt, durationMs })}>
			{children}
		</AssistantMessageContext.Provider>
	);
};
