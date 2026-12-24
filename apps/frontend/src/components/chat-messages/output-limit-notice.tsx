import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';

export const CONTINUE_PROMPT = 'Continue where you left off.';

/** Says that an answer stops short because the model reached its output limit, which providers report as a normal finish. */
export function OutputLimitNotice({ onContinue }: { onContinue?: () => void }) {
	return (
		<Callout role='status' variant='warning' className='max-w-xl px-4 py-3 text-sm'>
			<p className='font-medium'>The answer reached the model&apos;s output limit</p>
			<p className='mt-1 text-muted-foreground'>
				It was cut off before the end.
				{onContinue && ' Continue to get the rest, or ask for a shorter answer.'}
			</p>
			{onContinue && (
				<Button variant='secondary' size='sm' className='mt-3' onClick={onContinue}>
					Continue
				</Button>
			)}
		</Callout>
	);
}
