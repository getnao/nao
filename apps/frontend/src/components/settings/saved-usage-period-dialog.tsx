import { LocalizedText } from '@/contexts/locale.provider';
import { useEffect, useRef, useState } from 'react';
import {
	getUsageChartBucketCount,
	MAX_USAGE_CHART_BUCKETS_PER_REQUEST,
	USAGE_CHART_BUCKET_LIMIT_MESSAGE,
} from '@nao/backend/usage';
import type { Granularity, SavedUsagePeriod, SavedUsagePeriodInput } from '@nao/backend/usage';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

interface SavedUsagePeriodDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	savedPeriod?: SavedUsagePeriod;
	onSave: (value: SavedUsagePeriodInput) => void | Promise<void>;
}

export function SavedUsagePeriodDialog({ open, onOpenChange, savedPeriod, onSave }: SavedUsagePeriodDialogProps) {
	const [days, setDays] = useState('30');
	const [granularity, setGranularity] = useState<Granularity>('day');
	const [isPending, setIsPending] = useState(false);
	const [error, setError] = useState<string>();
	const savingRef = useRef(false);
	const parsedDays = Number(days);
	const hasValidDays = Number.isInteger(parsedDays) && parsedDays > 0;
	const bucketCount = hasValidDays ? getUsageChartBucketCount({ value: parsedDays, unit: 'day' }, granularity) : 0;
	const exceedsBucketLimit = bucketCount > MAX_USAGE_CHART_BUCKETS_PER_REQUEST;
	const suggestedGranularity = hasValidDays ? getSuggestedGranularity(parsedDays, granularity) : undefined;
	const isValid = hasValidDays && !exceedsBucketLimit;
	const validationMessage = !hasValidDays
		? 'Enter a positive whole number of days.'
		: exceedsBucketLimit
			? `${USAGE_CHART_BUCKET_LIMIT_MESSAGE} ${
					suggestedGranularity
						? `Use ${granularityLabels[suggestedGranularity].toLowerCase()} grouping for this range.`
						: 'Reduce the number of days.'
				}`
			: undefined;

	useEffect(() => {
		if (!open) {
			return;
		}
		setDays(String(savedPeriod?.days ?? 30));
		setGranularity(savedPeriod?.granularity ?? 'day');
		setError(undefined);
	}, [open, savedPeriod]);

	const save = async () => {
		if (!isValid || savingRef.current) {
			return;
		}
		savingRef.current = true;
		setIsPending(true);
		setError(undefined);
		try {
			await onSave({ days: parsedDays, granularity });
			onOpenChange(false);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : 'Unable to save this period.');
		} finally {
			savingRef.current = false;
			setIsPending(false);
		}
	};

	const handleOpenChange = (nextOpen: boolean) => {
		if (!nextOpen && isPending) {
			return;
		}
		onOpenChange(nextOpen);
	};

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogContent className='sm:max-w-md'>
				<DialogHeader>
					<DialogTitle>{savedPeriod ? <LocalizedText text={"Edit period filter"} /> : <LocalizedText text={"Create period filter"} />}</DialogTitle>
					<DialogDescription><LocalizedText text={"Choose the date range and grouping used by the usage charts."} /></DialogDescription>
				</DialogHeader>
				<form
					className='grid gap-4'
					onSubmit={(event) => {
						event.preventDefault();
						void save();
					}}
				>
					<div className='grid grid-cols-2 gap-3'>
						<div className='grid gap-2'>
							<label htmlFor='saved-usage-period-days' className='text-sm font-medium'><LocalizedText text={"Days"} /></label>
							<Input
								id='saved-usage-period-days'
								type='number'
								min={1}
								step={1}
								value={days}
								onChange={(event) => setDays(event.target.value)}
								aria-invalid={!hasValidDays || exceedsBucketLimit}
								aria-describedby={validationMessage ? 'saved-usage-period-validation' : undefined}
								autoFocus
							/>
						</div>
						<div className='grid gap-2'>
							<label htmlFor='saved-usage-period-granularity' className='text-sm font-medium'><LocalizedText text={"Granularity"} /></label>
							<Select value={granularity} onValueChange={(value) => setGranularity(value as Granularity)}>
								<SelectTrigger
									id='saved-usage-period-granularity'
									size='input'
									aria-invalid={exceedsBucketLimit}
									aria-describedby={exceedsBucketLimit ? 'saved-usage-period-validation' : undefined}
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value='hour'><LocalizedText text={"Hourly"} /></SelectItem>
									<SelectItem value='day'><LocalizedText text={"Daily"} /></SelectItem>
									<SelectItem value='month'><LocalizedText text={"Monthly"} /></SelectItem>
								</SelectContent>
							</Select>
						</div>
					</div>
					{validationMessage && (
						<p id='saved-usage-period-validation' className='text-sm text-destructive'>
							{validationMessage}
						</p>
					)}
					{error && (
						<p className='text-sm text-destructive' role='alert'>
							{error}
						</p>
					)}
					<div className='flex justify-end gap-2'>
						<Button
							type='button'
							variant='ghost'
							size='sm'
							disabled={isPending}
							onClick={() => handleOpenChange(false)}
						><LocalizedText text={"Cancel"} /></Button>
						<Button type='submit' size='sm' disabled={!isValid || isPending} isLoading={isPending}>
							{savedPeriod ? <LocalizedText text={"Save"} /> : <LocalizedText text={"Create"} />}
						</Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
}

const granularityLabels: Record<Granularity, string> = {
	hour: 'Hourly',
	day: 'Daily',
	month: 'Monthly',
};

const granularities: Granularity[] = ['hour', 'day', 'month'];

function getSuggestedGranularity(days: number, current: Granularity): Granularity | undefined {
	return granularities
		.slice(granularities.indexOf(current) + 1)
		.find(
			(granularity) =>
				getUsageChartBucketCount({ value: days, unit: 'day' }, granularity) <=
				MAX_USAGE_CHART_BUCKETS_PER_REQUEST,
		);
}
