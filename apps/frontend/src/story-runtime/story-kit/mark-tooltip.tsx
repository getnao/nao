import { cloneElement, useEffect, useId, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { MARK_ATTRIBUTE, placeTooltip, registerMark, tooltipLayer } from './tooltip-layer';
import type { HTMLAttributes, ReactElement, ReactNode } from 'react';

export interface TooltipCardProps {
	title: ReactNode;
	rows?: Record<string, ReactNode>;
}

export interface MarkTooltipProps extends TooltipCardProps {
	children: ReactElement<HTMLAttributes<HTMLElement> & { [MARK_ATTRIBUTE]?: string }>;
}

/** Shows a card next to the element it wraps while that element is hovered, tapped or focused. */
export function MarkTooltip({ title, rows, children }: MarkTooltipProps) {
	const id = useId();
	const [mark, setMark] = useState<Element | null>(null);

	useEffect(() => registerMark(id, setMark), [id]);
	useLayoutEffect(() => {
		if (mark) {
			placeTooltip(mark);
		}
	});

	return (
		<>
			{cloneElement(children, { [MARK_ATTRIBUTE]: id })}
			{mark &&
				createPortal(
					<div role='tooltip'>
						<TooltipCard title={title} rows={rows} />
					</div>,
					tooltipLayer(),
				)}
		</>
	);
}

/** The card alone, for the `content` of a Recharts tooltip, which is placed by Recharts. */
export function TooltipCard({ title, rows = {} }: TooltipCardProps) {
	return (
		<div className='nao-chart-tooltip'>
			<div className='nao-chart-tooltip__label'>{title}</div>
			{Object.entries(rows).map(([name, value]) => (
				<div key={name} className='nao-chart-tooltip__row'>
					<span className='nao-chart-tooltip__name'>{name}</span>
					<span className='nao-chart-tooltip__value'>{value}</span>
				</div>
			))}
		</div>
	);
}
