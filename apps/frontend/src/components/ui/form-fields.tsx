import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

type AnyForm = any;

interface TextFieldProps {
	form: AnyForm;
	name: string;
	label: string;
	type?: string;
	autoComplete?: string;
	placeholder?: string;
	hint?: string;
	required?: boolean;
	errorPlacement?: 'below' | 'label';
}

export function TextField({
	form,
	name,
	label,
	type = 'text',
	autoComplete,
	placeholder,
	hint,
	required = false,
	errorPlacement = 'below',
}: TextFieldProps) {
	return (
		<form.Field
			name={name}
			validators={required ? { onChange: validateRequired, onSubmit: validateRequired } : undefined}
		>
			{(field: {
				state: { value: string; meta: { errors: string[] } };
				handleChange: (v: string) => void;
				handleBlur: () => void;
			}) => {
				const error = field.state.meta.errors[0];
				const errorId = `${name}-error`;

				return (
					<div className='grid gap-2'>
						{errorPlacement === 'label' ? (
							<div className='flex min-w-0 items-center justify-between gap-2'>
								<FieldLabel htmlFor={name} label={label} hint={hint} />
								{error && <FieldError id={errorId} error={error} />}
							</div>
						) : (
							<FieldLabel htmlFor={name} label={label} hint={hint} />
						)}
						<Input
							id={name}
							name={name}
							type={type}
							autoComplete={autoComplete}
							placeholder={placeholder}
							value={field.state.value ?? ''}
							onChange={(e) => field.handleChange(e.target.value)}
							onBlur={field.handleBlur}
							required={required}
							aria-invalid={Boolean(error)}
							aria-describedby={error ? errorId : undefined}
						/>
						{errorPlacement === 'below' && error && <FieldError id={errorId} error={error} />}
					</div>
				);
			}}
		</form.Field>
	);
}

function validateRequired({ value }: { value: string }): string | undefined {
	return value.trim() ? undefined : 'Required';
}

interface PasswordFieldProps {
	form: AnyForm;
	name: string;
	label: string;
	placeholder?: string;
	hint?: string;
	required?: boolean;
	errorPlacement?: 'below' | 'label';
}

export function PasswordField({
	form,
	name,
	label,
	placeholder,
	hint,
	required = false,
	errorPlacement,
}: PasswordFieldProps) {
	return (
		<TextField
			form={form}
			name={name}
			label={label}
			type='password'
			autoComplete='new-password'
			placeholder={placeholder}
			hint={hint}
			required={required}
			errorPlacement={errorPlacement}
		/>
	);
}

interface TextareaFieldProps {
	form: AnyForm;
	name: string;
	label: string;
	placeholder?: string;
	hint?: string;
	required?: boolean;
	rows?: number;
	errorPlacement?: 'below' | 'label';
}

export function TextareaField({
	form,
	name,
	label,
	placeholder,
	hint,
	required = false,
	rows = 4,
	errorPlacement = 'below',
}: TextareaFieldProps) {
	return (
		<form.Field
			name={name}
			validators={required ? { onChange: validateRequired, onSubmit: validateRequired } : undefined}
		>
			{(field: {
				state: { value: string; meta: { errors: string[] } };
				handleChange: (v: string) => void;
				handleBlur: () => void;
			}) => {
				const error = field.state.meta.errors[0];
				const errorId = `${name}-error`;

				return (
					<div className='grid gap-2'>
						{errorPlacement === 'label' ? (
							<div className='flex min-w-0 items-center justify-between gap-2'>
								<FieldLabel htmlFor={name} label={label} hint={hint} />
								{error && <FieldError id={errorId} error={error} />}
							</div>
						) : (
							<FieldLabel htmlFor={name} label={label} hint={hint} />
						)}
						<Textarea
							id={name}
							name={name}
							placeholder={placeholder}
							value={field.state.value ?? ''}
							onChange={(e) => field.handleChange(e.target.value)}
							onBlur={field.handleBlur}
							required={required}
							rows={rows}
							className='font-mono text-xs'
							aria-invalid={Boolean(error)}
							aria-describedby={error ? errorId : undefined}
						/>
						{errorPlacement === 'below' && error && <FieldError id={errorId} error={error} />}
					</div>
				);
			}}
		</form.Field>
	);
}

function FieldLabel({ htmlFor, label, hint }: { htmlFor: string; label: string; hint?: string }) {
	return (
		<label htmlFor={htmlFor} className='text-sm font-medium text-foreground'>
			{label}
			{hint && <span className='ml-1 font-normal text-muted-foreground'>{hint}</span>}
		</label>
	);
}

function FieldError({ id, error }: { id: string; error: string }) {
	return (
		<p id={id} className='shrink-0 text-xs text-destructive'>
			{error}
		</p>
	);
}

interface FormErrorProps {
	error?: string;
	form?: AnyForm;
}

type FormLevelError = string | { form?: string; fields?: Record<string, string> } | undefined;

export function FormError({ error, form }: FormErrorProps) {
	// If form is provided, subscribe to form-level errors
	if (form) {
		return (
			<form.Subscribe selector={(state: { errorMap: { onSubmit?: FormLevelError } }) => state.errorMap.onSubmit}>
				{(formError: FormLevelError) => {
					// Extract error message from either string or object format
					const formErrorMessage = typeof formError === 'string' ? formError : formError?.form;
					const displayError = error || formErrorMessage;
					if (!displayError) {
						return null;
					}
					return <p className='text-red-500 text-center text-base'>{displayError}</p>;
				}}
			</form.Subscribe>
		);
	}

	// Fallback for standalone error prop
	if (!error) {
		return null;
	}
	return <p className='text-red-500 text-center text-base'>{error}</p>;
}

export function getSubmitErrorMessage(error: unknown, fallback: string): string {
	return error instanceof Error && error.message ? error.message : fallback;
}

interface FormActionsProps {
	form: AnyForm;
	submitText: string;
	onCancel?: () => void;
	showCancel?: boolean;
	isPending?: boolean;
	submitIcon?: React.ReactNode;
}

export function FormActions({
	form,
	submitText,
	onCancel,
	showCancel = true,
	isPending = false,
	submitIcon,
}: FormActionsProps) {
	return (
		<form.Subscribe selector={(state: { canSubmit: boolean }) => state.canSubmit}>
			{(canSubmit: boolean) => (
				<div className='flex justify-end gap-2'>
					{showCancel && onCancel && (
						<button
							type='button'
							onClick={onCancel}
							className='px-3 py-1.5 text-sm font-medium rounded-md hover:bg-muted transition-colors'
						>
							Cancel
						</button>
					)}
					<button
						type='submit'
						disabled={!canSubmit || isPending}
						className='inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors'
					>
						{submitIcon}
						{submitText}
					</button>
				</div>
			)}
		</form.Subscribe>
	);
}
