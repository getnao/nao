import { Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';

interface SearchFieldProps {
	value: string;
	onChange: (value: string) => void;
	placeholder: string;
	className?: string;
}

/** A compact pill search with a clear button; Escape clears it too. */
export function SearchField({ value, onChange, placeholder, className }: SearchFieldProps) {
	return (
		<div
			className={cn(
				'flex h-7 min-w-0 items-center gap-1.5 rounded-full bg-muted/60 pr-1 pl-2.5 text-muted-foreground transition-colors focus-within:bg-background focus-within:ring-1 focus-within:ring-ring',
				className,
			)}
		>
			<Search className='size-3.5 shrink-0' />
			<input
				type='text'
				value={value}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === 'Escape' && value) {
						event.preventDefault();
						event.stopPropagation();
						onChange('');
					}
				}}
				placeholder={placeholder}
				aria-label={placeholder}
				className='h-full min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground'
			/>
			{value && (
				<button
					type='button'
					aria-label='Clear search'
					onClick={() => onChange('')}
					className='flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-muted hover:text-foreground'
				>
					<X className='size-3' />
				</button>
			)}
		</div>
	);
}
