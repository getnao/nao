import { createFileRoute } from '@tanstack/react-router';
import { StoriesMonitoring } from '@/components/monitoring/stories-monitoring';

export const Route = createFileRoute('/_sidebar-layout/settings/monitoring/stories')({
	component: StoriesMonitoring,
});
