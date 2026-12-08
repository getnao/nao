import { LocalizedText } from '@/contexts/locale.provider';
import { Maximize2, Minimize2 } from 'lucide-react';

import { filterButtonClassName } from '@/components/settings/usage-filters';
import { Button } from '@/components/ui/button';

type ExpandReplayToggleProps = {
	isExpanded: boolean;
	onToggle: () => void;
};

export function ExpandReplayToggle({ isExpanded, onToggle }: ExpandReplayToggleProps) {
	const Icon = isExpanded ? Minimize2 : Maximize2;

	return (
		<Button
			variant='ghost-no-hover'
			size='sm'
			onClick={onToggle}
			aria-pressed={isExpanded}
			aria-controls='usage-overview'
			className={filterButtonClassName()}
		>
			<Icon className='size-3.5' />
			{isExpanded ? <LocalizedText text={"Show charts"} /> : <LocalizedText text={"Expand replay"} />}
		</Button>
	);
}
