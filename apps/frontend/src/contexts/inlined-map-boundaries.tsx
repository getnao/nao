import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import type { StoryMapBoundary } from '@nao/shared/story-app';

/** Region shapes a signed-out page received with its story, keyed by boundary set key or `boundaries_url`. */
type InlinedMapBoundaries = Record<string, StoryMapBoundary>;

const InlinedMapBoundariesContext = createContext<InlinedMapBoundaries | undefined>(undefined);

export function InlinedMapBoundariesProvider({
	value,
	children,
}: {
	value: InlinedMapBoundaries;
	children: ReactNode;
}) {
	return <InlinedMapBoundariesContext.Provider value={value}>{children}</InlinedMapBoundariesContext.Provider>;
}

export function useInlinedMapBoundaries(): InlinedMapBoundaries | undefined {
	return useContext(InlinedMapBoundariesContext);
}
