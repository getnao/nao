import { StoryChartEditProvider } from './story-chart-edit';
import { StoryMapEditProvider } from './story-map-edit';
import { StoryTabEditProvider } from './story-tab-edit';
import { StoryTableEditProvider } from './story-table-edit';
import type { StoryBlockEditParams } from './use-story-block-edit';

interface StoryBlockEditProvidersProps extends StoryBlockEditParams {
	enabled: boolean;
	children: React.ReactNode;
}

/** Lets the charts, tables, maps and tabs of a saved markdown story be edited in place, each edit saved as a new version. */
export function StoryBlockEditProviders({ enabled, children, ...story }: StoryBlockEditProvidersProps) {
	return (
		<StoryChartEditProvider enabled={enabled} {...story}>
			<StoryTableEditProvider enabled={enabled} {...story}>
				<StoryMapEditProvider enabled={enabled} {...story}>
					<StoryTabEditProvider enabled={enabled} {...story}>
						{children}
					</StoryTabEditProvider>
				</StoryMapEditProvider>
			</StoryTableEditProvider>
		</StoryChartEditProvider>
	);
}
