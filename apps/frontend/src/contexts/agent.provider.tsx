import { createContext, useContext, useLayoutEffect, useMemo, useState } from 'react';
import { useSyncExternalStoreWithSelector } from 'use-sync-external-store/shim/with-selector';
import type { UIMessage } from '@nao/backend/chat';

import type { AgentHelpers, AgentMode, AgentRequestBodyGetter } from '@/hooks/use-agent';
import { useAgent, useSyncMessages } from '@/hooks/use-agent';
import { useKeyboardShortcuts } from '@/hooks/use-keyboard-shortcuts';
import { useStreamEndSound } from '@/hooks/use-stream-end-sound';

export type AgentActions = Pick<
	AgentHelpers,
	| 'chatId'
	| 'mode'
	| 'isReadonly'
	| 'setMessages'
	| 'queueOrSendMessage'
	| 'editMessage'
	| 'resendMessage'
	| 'switchMessageVersion'
	| 'submitQueuedMessageNow'
	| 'steerQueuedMessage'
	| 'cancelAgent'
	| 'clearError'
	| 'setSelectedModel'
	| 'setMentions'
	| 'setAdminMode'
>;

export const AgentContext = createContext<AgentHelpers | null>(null);
const AgentActionsContext = createContext<AgentActions | null>(null);
const AgentRunningContext = createContext<boolean>(false);
const AgentErrorContext = createContext<Error | undefined>(undefined);
const EMPTY_MESSAGES: UIMessage[] = [];
const emptyMessagesStore = createAgentMessagesStore(EMPTY_MESSAGES);
const AgentMessagesContext = createContext<AgentMessagesStore>(emptyMessagesStore);
const AgentMessagesValueContext = createContext<UIMessage[]>(EMPTY_MESSAGES);

export const useAgentContext = () => {
	const agent = useContext(AgentContext);
	if (!agent) {
		throw new Error('useAgentContext must be used within a AgentProvider');
	}
	return agent;
};

export const useOptionalAgentContext = () => useContext(AgentContext);

/** Stable actions and identity fields that do not change on model switches, errors, or streaming state transitions. */
export const useAgentActions = (): AgentActions => {
	const actions = useContext(AgentActionsContext);
	if (!actions) {
		throw new Error('useAgentActions must be used within a AgentProvider');
	}
	return actions;
};

export const useOptionalAgentActions = (): AgentActions | null => useContext(AgentActionsContext);

export const useAgentRunning = (): boolean => useContext(AgentRunningContext);

export const useAgentError = (): Error | undefined => useContext(AgentErrorContext);

export const useAgentMessages = () => useContext(AgentMessagesValueContext);

export const useAgentMessagesGetter = () => useContext(AgentMessagesContext).getSnapshot;

export const useAgentMessagesSelector = <Selection,>(
	selector: (messages: UIMessage[]) => Selection,
	isEqual?: (left: Selection, right: Selection) => boolean,
) => {
	const store = useContext(AgentMessagesContext);
	return useSyncExternalStoreWithSelector(store.subscribe, store.getSnapshot, store.getSnapshot, selector, isEqual);
};

export interface Props {
	children: React.ReactNode;
	disableNavigation?: boolean;
	mode?: AgentMode;
	getRequestBody?: AgentRequestBodyGetter;
	adminMode?: boolean;
}

export const AgentProvider = ({ children, disableNavigation, mode = 'default', getRequestBody, adminMode }: Props) => {
	const agent = useAgent({
		disableNavigation,
		mode,
		getRequestBody,
		restoreAdminModeFromHistory: adminMode === undefined,
	});
	const { setAdminMode } = agent;
	const [messagesStore] = useState(() => createAgentMessagesStore(agent.messages));
	const actions = useMemo<AgentActions>(
		() => ({
			chatId: agent.chatId,
			mode: agent.mode,
			setMessages: agent.setMessages,
			queueOrSendMessage: agent.queueOrSendMessage,
			editMessage: agent.editMessage,
			resendMessage: agent.resendMessage,
			switchMessageVersion: agent.switchMessageVersion,
			submitQueuedMessageNow: agent.submitQueuedMessageNow,
			steerQueuedMessage: agent.steerQueuedMessage,
			cancelAgent: agent.cancelAgent,
			clearError: agent.clearError,
			setSelectedModel: agent.setSelectedModel,
			setMentions: agent.setMentions,
			setAdminMode: agent.setAdminMode,
		}),
		[
			agent.chatId,
			agent.mode,
			agent.setMessages,
			agent.queueOrSendMessage,
			agent.editMessage,
			agent.resendMessage,
			agent.switchMessageVersion,
			agent.submitQueuedMessageNow,
			agent.steerQueuedMessage,
			agent.cancelAgent,
			agent.clearError,
			agent.setSelectedModel,
			agent.setMentions,
			agent.setAdminMode,
		],
	);
	const value = useMemo<AgentHelpers>(
		() => ({
			...actions,
			status: agent.status,
			isRunning: agent.isRunning,
			isCatchingUp: agent.isCatchingUp,
			isLoadingMessages: agent.isLoadingMessages,
			error: agent.error,
			selectedModel: agent.selectedModel,
			usesDefaultModel: agent.usesDefaultModel,
			adminMode: agent.adminMode,
		}),
		[
			actions,
			agent.status,
			agent.isRunning,
			agent.isCatchingUp,
			agent.isLoadingMessages,
			agent.error,
			agent.selectedModel,
			agent.usesDefaultModel,
			agent.adminMode,
		],
	);

	useLayoutEffect(() => {
		if (adminMode !== undefined) {
			setAdminMode(adminMode);
		}
	}, [adminMode, setAdminMode]);

	useLayoutEffect(() => {
		messagesStore.setMessages(agent.messages);
		messagesStore.notifySubscribers();
	}, [messagesStore, agent.messages]);

	useKeyboardShortcuts({
		'stop-generation': agent.isRunning ? agent.cancelAgent : undefined,
	});
	useSyncMessages({ agent });
	useStreamEndSound(agent.isRunning);

	return (
		<AgentActionsContext.Provider value={actions}>
			<AgentRunningContext.Provider value={agent.isRunning}>
				<AgentErrorContext.Provider value={agent.error}>
					<AgentContext.Provider value={value}>
						<AgentMessagesContext.Provider value={messagesStore}>
							<AgentMessagesValueContext.Provider value={agent.messages}>
								{children}
							</AgentMessagesValueContext.Provider>
						</AgentMessagesContext.Provider>
					</AgentContext.Provider>
				</AgentErrorContext.Provider>
			</AgentRunningContext.Provider>
		</AgentActionsContext.Provider>
	);
};

export const ReadonlyAgentMessagesProvider = ({
	messages,
	chatId,
	children,
}: {
	messages: UIMessage[];
	chatId?: string;
	children: React.ReactNode;
}) => {
	const [messagesStore] = useState(() => createAgentMessagesStore(messages));
	const actions = useMemo<AgentActions>(
		() => ({
			chatId,
			mode: 'default',
			setMessages: noop,
			queueOrSendMessage: noopPromise,
			editMessage: noopPromise,
			resendMessage: noopPromise,
			switchMessageVersion: noopPromise,
			submitQueuedMessageNow: noopPromise,
			steerQueuedMessage: noopPromise,
			cancelAgent: noopPromise,
			clearError: noop,
			setSelectedModel: noop,
			setMentions: noop,
			setAdminMode: noop,
			isReadonly: true,
		}),
		[chatId],
	);
	const value = useMemo<AgentHelpers>(
		() => ({
			...actions,
			status: 'ready',
			isRunning: false,
			isCatchingUp: false,
			isLoadingMessages: false,
			error: undefined,
			selectedModel: null,
			usesDefaultModel: true,
			adminMode: false,
		}),
		[actions],
	);

	useLayoutEffect(() => {
		messagesStore.setMessages(messages);
		messagesStore.notifySubscribers();
	}, [messagesStore, messages]);

	return (
		<AgentActionsContext.Provider value={actions}>
			<AgentRunningContext.Provider value={false}>
				<AgentErrorContext.Provider value={undefined}>
					<AgentContext.Provider value={value}>
						<AgentMessagesContext.Provider value={messagesStore}>
							<AgentMessagesValueContext.Provider value={messages}>
								{children}
							</AgentMessagesValueContext.Provider>
						</AgentMessagesContext.Provider>
					</AgentContext.Provider>
				</AgentErrorContext.Provider>
			</AgentRunningContext.Provider>
		</AgentActionsContext.Provider>
	);
};

interface AgentMessagesStore {
	subscribe: (listener: () => void) => () => void;
	getSnapshot: () => UIMessage[];
	setMessages: (messages: UIMessage[]) => void;
	notifySubscribers: () => void;
}

function createAgentMessagesStore(initialMessages: UIMessage[]): AgentMessagesStore {
	let messages = initialMessages;
	const listeners = new Set<() => void>();

	return {
		subscribe: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		getSnapshot: () => messages,
		setMessages: (nextMessages) => {
			if (messages === nextMessages) {
				return;
			}
			messages = nextMessages;
		},
		notifySubscribers: () => {
			listeners.forEach((listener) => listener());
		},
	};
}

const noop = () => {};
const noopPromise = async () => {};
