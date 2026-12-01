import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import type { ToolCallDensity } from '@nao/shared/types';
import { useMemoObject } from '@/hooks/useMemoObject';

interface ChatViewContextValue {
	expandOnError: boolean;
	/** Forces a density for this view over the viewer's own choice, such as Compact when replaying someone's chat. */
	toolCallDensity?: ToolCallDensity;
}

const ChatViewContext = createContext<ChatViewContextValue>({
	expandOnError: false,
});

export const useChatView = () => useContext(ChatViewContext);

export const ChatViewProvider = ({
	expandOnError,
	toolCallDensity,
	children,
}: {
	expandOnError: boolean;
	toolCallDensity?: ToolCallDensity;
	children: ReactNode;
}) => {
	const value = useMemoObject({ expandOnError, toolCallDensity });
	return <ChatViewContext.Provider value={value}>{children}</ChatViewContext.Provider>;
};
