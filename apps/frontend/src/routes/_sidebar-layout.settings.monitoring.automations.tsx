import { createFileRoute } from '@tanstack/react-router';
import { AutomationsMonitoring } from '@/components/monitoring/automations-monitoring';
import { requireAutomationsEnabled } from '@/lib/route-guards';

export const Route = createFileRoute('/_sidebar-layout/settings/monitoring/automations')({
	beforeLoad: requireAutomationsEnabled,
	component: AutomationsMonitoring,
});
