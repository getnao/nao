import { getSafeRedirectPath } from './safe-redirect';

export const SIGNUP_UNDER_REVIEW_MESSAGE =
	'Thanks for signing up! Our team is reviewing your account, and we will email you as soon as it is ready.';

interface AuthError {
	code?: string;
	message?: string;
}

export function buildEmailVerificationCallbackUrl(redirect: string | null | undefined): string {
	const safeRedirect = getSafeRedirectPath(redirect);
	if (!safeRedirect) {
		return '/email-verified';
	}
	return `/email-verified?${new URLSearchParams({ redirect: safeRedirect }).toString()}`;
}

export function isEmailNotVerifiedError(error: AuthError): boolean {
	return error.code?.toUpperCase() === 'EMAIL_NOT_VERIFIED';
}

/** Signup screening held the account until a teammate approves it. */
export function isSignupUnderReview(error: string | undefined): boolean {
	return error?.toUpperCase() === 'SIGNUP_UNDER_REVIEW';
}

export function getSignInErrorMessage(error: string | undefined): string | undefined {
	if (isSignupUnderReview(error)) {
		return SIGNUP_UNDER_REVIEW_MESSAGE;
	}
	if (error?.toLowerCase() === 'account_not_linked') {
		return 'An account with this email already exists. Log in with your email and password to verify it, then try again.';
	}
	return error;
}

export function getEmailVerificationErrorTitle(error: string | undefined): string {
	return error?.toUpperCase() === 'ACCOUNT_DEACTIVATED' ? 'Account deactivated' : 'Email not verified';
}

export function getEmailVerificationErrorMessage(error: string | undefined): string | undefined {
	switch (error?.toUpperCase()) {
		case 'ACCOUNT_DEACTIVATED':
			return 'This account has been deactivated, so it cannot sign in.';
		case 'TOKEN_EXPIRED':
			return 'This verification link has expired. Log in again to receive a new one.';
		case 'INVALID_TOKEN':
		case 'INVALID_USER':
		case 'USER_NOT_FOUND':
			return 'This verification link is invalid. Log in again to receive a new one.';
		default:
			return undefined;
	}
}
