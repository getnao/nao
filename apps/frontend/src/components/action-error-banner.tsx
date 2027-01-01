export function ActionErrorBanner({ message }: { message: string }) {
	return (
		<div className='border-b bg-red-500/5 px-4 py-2 text-xs text-red-600 dark:text-red-400' role='alert'>
			{message}
		</div>
	);
}
