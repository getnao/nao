// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReactNode } from 'react';
import { EmailVerified } from '@/routes/email-verified';
import { Login } from '@/routes/login';
import { SignUp } from '@/routes/signup';

const mocks = vi.hoisted(() => ({
	formValues: {} as Record<string, string | boolean>,
	navigate: vi.fn(),
	publicConfig: {
		emailVerificationEnabled: true,
		enableUserLogin: true,
		enableUserSignup: true,
		naoMode: 'cloud',
	},
	push: vi.fn(),
	searchByPath: {} as Record<string, { error?: string; redirect?: string }>,
	sendVerificationEmail: vi.fn(),
	signInEmail: vi.fn(),
	signUpEmail: vi.fn(),
	handleJwtSignIn: vi.fn(),
	jwtConfig: null as { organizationRolesManagedByIdp: boolean } | null,
}));

vi.mock('@tanstack/react-router', () => ({
	createFileRoute: (path: string) => (options: Record<string, unknown>) => ({
		...options,
		useSearch: () => mocks.searchByPath[path] ?? {},
	}),
	Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
	useNavigate: () => mocks.navigate,
	useRouter: () => ({ history: { push: mocks.push } }),
}));

vi.mock('@tanstack/react-form', () => ({
	useForm: (options: { onSubmit: (input: { value: Record<string, string | boolean> }) => Promise<void> }) => ({
		submit: () => options.onSubmit({ value: mocks.formValues }),
	}),
}));

vi.mock('@tanstack/react-query', () => ({
	useQuery: (options: { queryKey: string }) =>
		options.queryKey === 'public-config'
			? { data: mocks.publicConfig, isLoading: false }
			: options.queryKey === 'jwt-config'
				? { data: mocks.jwtConfig, isLoading: false }
				: { data: true, isLoading: false },
	useMutation: (options: { mutationFn: () => Promise<void>; onError: (error: Error) => void }) => ({
		mutate: () => void options.mutationFn().catch(options.onError),
		isPending: false,
		isSuccess: false,
	}),
}));

vi.mock('@/main', () => ({
	trpc: {
		authConfig: {
			smtp: { isSetup: { queryOptions: () => ({ queryKey: 'smtp' }) } },
			jwt: { getConfig: { queryOptions: () => ({ queryKey: 'jwt-config' }) } },
		},
		system: { getPublicConfig: { queryOptions: () => ({ queryKey: 'public-config' }) } },
	},
}));

vi.mock('@/components/auth-form', () => ({
	AuthForm: ({
		content,
		form,
		serverError,
		title,
	}: {
		content?: ReactNode;
		form?: { submit: () => Promise<void> };
		serverError?: string;
		title: string;
	}) => (
		<div>
			<h1>{title}</h1>
			{serverError && <p role='alert'>{serverError}</p>}
			{content ?? <button onClick={() => void form?.submit()}>Submit</button>}
		</div>
	),
	FormTextField: () => null,
}));

vi.mock('@/hooks/use-nao-mode', () => ({
	useIsCloud: () => mocks.publicConfig.naoMode === 'cloud',
}));

vi.mock('@/lib/auth-client', () => ({
	sendVerificationEmail: (...args: unknown[]) => mocks.sendVerificationEmail(...args),
	signIn: { email: (...args: unknown[]) => mocks.signInEmail(...args) },
	signUp: { email: (...args: unknown[]) => mocks.signUpEmail(...args) },
	handleJwtSignIn: () => mocks.handleJwtSignIn(),
}));

vi.mock('@/lib/last-sign-in-method', () => ({
	rememberSignInMethod: vi.fn(),
}));

describe('email verification auth routes', () => {
	beforeEach(() => {
		mocks.formValues = {};
		mocks.publicConfig = {
			emailVerificationEnabled: true,
			enableUserLogin: true,
			enableUserSignup: true,
			naoMode: 'cloud',
		};
		mocks.searchByPath = {};
		mocks.navigate.mockReset();
		mocks.push.mockReset();
		mocks.sendVerificationEmail.mockReset().mockResolvedValue({ error: null });
		mocks.signInEmail.mockReset();
		mocks.signUpEmail.mockReset();
		mocks.handleJwtSignIn.mockReset().mockResolvedValue(undefined);
		mocks.jwtConfig = null;
		window.history.replaceState({}, '', '/');
	});

	afterEach(cleanup);

	it.each([
		['once when JWT sign-in is configured', { organizationRolesManagedByIdp: false }, 1],
		['never when JWT sign-in is not configured', null, 0],
	])('signs in with the gateway token %s', (_case, jwtConfig, expectedCalls) => {
		mocks.jwtConfig = jwtConfig;

		const { rerender } = render(<Login />);
		rerender(<Login />);

		expect(mocks.handleJwtSignIn).toHaveBeenCalledTimes(expectedCalls);
	});

	it('shows why the gateway token was refused', async () => {
		mocks.jwtConfig = { organizationRolesManagedByIdp: false };
		mocks.handleJwtSignIn.mockRejectedValue(new Error('The sign-in token is invalid.'));

		render(<Login />);

		expect((await screen.findByRole('alert')).textContent).toBe('The sign-in token is invalid.');
	});

	it('replaces successful cloud sign-up with a check-inbox state', async () => {
		mocks.searchByPath['/signup'] = { redirect: '/settings' };
		mocks.formValues = {
			name: 'New User',
			email: 'new@example.com',
			password: 'password123',
			requiresPasswordReset: false,
			messagingProviderCode: '',
		};
		mocks.signUpEmail.mockResolvedValue({ error: null });

		render(<SignUp />);
		fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

		expect(await screen.findByRole('heading', { name: 'Check your inbox' })).toBeTruthy();
		expect(mocks.signUpEmail).toHaveBeenCalledWith(
			expect.objectContaining({
				email: 'new@example.com',
				callbackURL: '/email-verified?redirect=%2Fsettings',
			}),
			{ disableSignal: true },
		);
		expect(mocks.navigate).not.toHaveBeenCalledWith({ to: '/' });

		fireEvent.click(screen.getByRole('button', { name: 'Use a different email' }));
		expect(screen.getByRole('heading', { name: 'Sign up' })).toBeTruthy();
	});

	it('continues after cloud sign-up when email verification is disabled', async () => {
		mocks.publicConfig.emailVerificationEnabled = false;
		mocks.searchByPath['/signup'] = { redirect: '/settings' };
		mocks.formValues = {
			name: 'New User',
			email: 'new@example.com',
			password: 'password123',
			requiresPasswordReset: false,
			messagingProviderCode: '',
		};
		mocks.signUpEmail.mockResolvedValue({ error: null });

		render(<SignUp />);
		fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

		await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/settings'));
		expect(screen.queryByRole('heading', { name: 'Check your inbox' })).toBeNull();
	});

	it('requests a verification email and shows check-inbox for an unverified login', async () => {
		mocks.searchByPath['/login'] = { redirect: '/settings' };
		mocks.formValues = { email: 'new@example.com', password: 'password123' };
		mocks.signInEmail.mockResolvedValue({
			error: { code: 'EMAIL_NOT_VERIFIED', message: 'Email not verified' },
		});

		render(<Login />);
		fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

		await waitFor(() => expect(screen.getByRole('heading', { name: 'Check your inbox' })).toBeTruthy());
		expect(mocks.signInEmail).toHaveBeenCalledWith(expect.not.objectContaining({ callbackURL: expect.anything() }));
		expect(mocks.sendVerificationEmail).toHaveBeenCalledWith({
			email: 'new@example.com',
			callbackURL: '/email-verified?redirect=%2Fsettings',
		});
	});

	it.each([
		[{ status: 429 }, 'Too many requests. Wait a minute before trying again.'],
		[{ status: 500 }, 'We could not send a verification email. Please try again.'],
	])('shows guidance when the initial verification email fails', async (error, message) => {
		mocks.formValues = { email: 'new@example.com', password: 'password123' };
		mocks.signInEmail.mockResolvedValue({
			error: { code: 'EMAIL_NOT_VERIFIED', message: 'Email not verified' },
		});
		mocks.sendVerificationEmail.mockResolvedValue({ error });

		render(<Login />);
		fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

		expect((await screen.findByRole('alert')).textContent).toContain(message);
		expect(screen.queryByRole('heading', { name: 'Check your inbox' })).toBeNull();
	});

	it('keeps the verified email tab on a completion screen with a continue fallback', () => {
		mocks.searchByPath['/email-verified'] = { redirect: '/settings' };

		render(<EmailVerified />);
		fireEvent.click(screen.getByRole('button', { name: 'Continue to nao' }));

		expect(mocks.push).toHaveBeenCalledWith('/settings');
	});

	it('tells a deactivated account following its verification link that it is deactivated', () => {
		mocks.searchByPath['/email-verified'] = { error: 'ACCOUNT_DEACTIVATED' };

		render(<EmailVerified />);

		expect(screen.getByRole('heading', { name: 'Account deactivated' })).toBeTruthy();
		expect(screen.getByRole('alert').textContent).toBe('This account has been deactivated, so it cannot sign in.');
	});

	it('uses a document navigation to continue OAuth authorization after verification', () => {
		const oauthAuthorizeUrl = '/api/auth/oauth2/authorize?client_id=client&state=state';
		mocks.searchByPath['/email-verified'] = { redirect: oauthAuthorizeUrl };

		render(<EmailVerified />);

		expect(screen.getByRole('link', { name: 'Continue to nao' }).getAttribute('href')).toBe(oauthAuthorizeUrl);
	});
});
