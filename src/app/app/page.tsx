import ApplicationRoot from '@/components/gradeup/application-root';
import type { LandingAction } from '@/components/landing/landing-page';
import type { PageView } from '@/lib/types';
import { PAGE_TITLES } from '@/lib/navigation.config';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '@/lib/auth/jwt';

const AUTH_VIEWS = new Set<LandingAction>(['entry', 'create-choice', 'login', 'register-school', 'register-user']);
const APP_PAGES = new Set(Object.keys(PAGE_TITLES));

export default async function AppPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { view, page } = await searchParams;
  const viewValue = typeof view === 'string' ? view : '';
  const pageValue = typeof page === 'string' ? page : '';
  // Old local tabs can be controlled by a production worker that serves stale
  // Next chunks. Repair that cache once when an old login link is opened.
  if (process.env.NODE_ENV === 'development' && viewValue === 'login') {
    redirect('/dev-cache-repair.html');
  }
  // The former public CTA linked straight to `?view=login`. Keep that legacy
  // URL working as the new app entry so old tabs/bookmarks still see both paths.
  const initialAuthView = viewValue === 'sign-in' ? 'login' : viewValue === 'login'
    ? 'entry'
    : AUTH_VIEWS.has(viewValue as LandingAction)
      ? (viewValue as LandingAction)
      : 'entry';

  const initialPage = pageValue && APP_PAGES.has(pageValue) ? pageValue as PageView : undefined;
  const cookieStore = await cookies();
  const initialHasSession = Boolean(cookieStore.get(ACCESS_COOKIE)?.value || cookieStore.get(REFRESH_COOKIE)?.value);
  return <ApplicationRoot initialAuthView={initialAuthView} initialPage={initialPage} initialHasSession={initialHasSession} />;
}
