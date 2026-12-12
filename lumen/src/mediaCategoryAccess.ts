// Which media categories this account may open. The page gate (MediaCategoryRoute) and the
// links that lead to those pages (search suggestions) ask the same question, so a link never
// lands on the "turned off for your account" note.
import { useAuth } from './auth';
import type { PublicSettings } from './hooks';
import { useApi } from './hooks';

export type MediaCategory = 'movie' | 'tv' | 'ebook' | 'audiobook';

/** The server's categories and the account's own; both must allow a category. */
export function useMediaCategoryAccess() {
  const pub = useApi<PublicSettings>('/settings/public');
  const { user } = useAuth();
  const mine = useApi<{ enabledMediaCategories?: Record<string, boolean> }>(
    user ? `/user/${user.id}/settings/main` : null
  );
  const userSettled = user !== undefined && (!user || !!mine.data);
  const enabled = pub.data?.enabledMediaCategories || {};
  const personal = mine.data?.enabledMediaCategories || {};
  const allows = (key: MediaCategory) =>
    enabled[key] !== false && personal[key] !== false;
  return { pub, mine, user, userSettled, allows };
}

/**
 * Which format a book link opens when the box is not scoped to one: ebooks, unless this
 * account has ebooks off and audiobooks on (the ebook page would only say it is off).
 */
export function useDefaultBookFormat(): 'ebook' | 'audiobook' {
  const { allows } = useMediaCategoryAccess();
  return !allows('ebook') && allows('audiobook') ? 'audiobook' : 'ebook';
}
