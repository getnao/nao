import { joinClassNames } from '@nao/shared/class-names';
import type { CSSProperties, ReactNode } from 'react';

export interface SlideProps {
	children: ReactNode;
	title?: ReactNode;
	eyebrow?: ReactNode;
	className?: string;
	style?: CSSProperties;
}

export function Slide({ children, title, eyebrow, className, style }: SlideProps) {
	return (
		<div className={joinClassNames('nao-slide', className)} style={style}>
			{(title || eyebrow) && (
				<header className='nao-slide__heading'>
					{eyebrow && <div className='nao-slide__eyebrow'>{eyebrow}</div>}
					{title && <h2 className='nao-slide__title'>{title}</h2>}
				</header>
			)}
			{children}
		</div>
	);
}
