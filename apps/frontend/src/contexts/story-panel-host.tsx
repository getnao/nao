import { createContext, useContext } from 'react';

type StoryPanelHost = { onClose: () => void; onExpand: () => void };

/** Set when a story page is shown in a side panel, so its own header closes the panel and expands it to a page. */
const StoryPanelHostContext = createContext<StoryPanelHost | null>(null);

export const StoryPanelHostProvider = StoryPanelHostContext.Provider;

export function useStoryPanelHost(): StoryPanelHost | null {
	return useContext(StoryPanelHostContext);
}
