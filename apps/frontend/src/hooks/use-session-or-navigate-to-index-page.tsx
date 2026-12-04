import { useQuery } from '@tanstack/react-query';
import { useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { useEffect } from 'react';

import { useAuthRoute } from '@/hooks/use-auth-route';
import { useSession } from '@/lib/auth-client';
import { getSafeRedirectPath } from '@/lib/safe-redirect';
import { trpc } from '@/main';

const AUTH_ENTRY_ROUTES = ['/login', '/forgot-password', '/reset-password'];
const PUBLIC_AUTH_ROUTES = [...AUTH_ENTRY_ROUTES, '/email-verified'];

export const useSessionOrNavigateToIndexPage = () => {
	const navigate = useNavigate();
	const router = useRouter();
	const session = useSession();
	const navigation = useAuthRoute();
	const pathname = useRouterState({ select: (s) => s.location.pathname });
	const searchStr = useRouterState({ select: (s) => s.location.searchStr });
	const config = useQuery(trpc.system.getPublicConfig.queryOptions());
	const isUserSignupEnabled = config.data?.enableUserSignup === true;

	useEffect(() => {
		if (session.isPending || config.isPending) {
			return;
		}

		const canStayUnauthenticated =
			PUBLIC_AUTH_ROUTES.includes(pathname) ||
			pathname.startsWith('/embed') ||
			pathname.startsWith('/shared-story') ||
			(pathname === '/signup' && isUserSignupEnabled);

		if (!session.data && !canStayUnauthenticated) {
			const redirect = getSafeRedirectPath(`${pathname}${searchStr ?? ''}`) ?? undefined;
			if (pathname === '/signup') {
				navigate({ to: '/login', search: { error: 'Sign up is disabled.', redirect } });
			} else {
				navigate({ to: navigation, search: { redirect } });
			}
		}

		if (session.data && (AUTH_ENTRY_ROUTES.includes(pathname) || pathname === '/signup')) {
			const redirect = getSafeRedirectPath(new URLSearchParams(searchStr ?? '').get('redirect'));
			if (redirect) {
				router.history.push(redirect);
			} else {
				navigate({ to: '/' });
			}
		}
	}, [
		session.isPending,
		session.data,
		config.isPending,
		navigate,
		router,
		navigation,
		pathname,
		searchStr,
		isUserSignupEnabled,
	]);

	return {
		...session,
		isPending: session.isPending || config.isPending,
	};
};
