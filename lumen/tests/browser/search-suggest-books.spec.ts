import { expect, test, type Page } from '@playwright/test';
import { testAppPath } from './testAppPath';

// An account with Ebooks off and Audiobooks on: a book picked from the suggestions must open
// its audiobook page (the same page its result card opens), never the ebook page that only
// says the category is turned off.
const FAHRENHEIT = {
  mediaType: 'book',
  id: 'OL893415W',
  title: 'Fahrenheit 451',
  year: '1953',
  subtitle: 'Ray Bradbury',
};

async function audiobookOnlyFixtures(page: Page) {
  await page.route('**/lumen-config.json', (r) => r.fulfill({ json: {} }));
  await page.route('**/api/v1/**', (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.slice('/api/v1'.length);
    if (path === '/auth/me')
      return route.fulfill({
        json: { id: 1, displayName: 'Viewer', permissions: 2 },
      });
    if (path === '/settings/public')
      return route.fulfill({
        json: {
          applicationTitle: 'SeerrNG',
          booksEnabled: true,
          ebookServiceEnabled: false,
          audiobookServiceEnabled: true,
          enabledMediaCategories: { ebook: false, audiobook: true },
        },
      });
    if (path === '/user/1/settings/main') return route.fulfill({ json: {} });
    if (path === '/search/suggest') {
      const q = url.searchParams.get('q') ?? '';
      const hit = q.toLowerCase().startsWith('fahr');
      return route.fulfill({
        json: {
          query: q,
          queries: [],
          people: [],
          titles: hit ? [FAHRENHEIT] : [],
        },
      });
    }
    if (path.startsWith('/book/OL893415W'))
      return route.fulfill({
        json: { id: 'OL893415W', title: 'Fahrenheit 451', authors: [] },
      });
    return route.fulfill({
      json: { page: 1, totalPages: 1, totalResults: 0, results: [] },
    });
  });
}

const searchBox = (page: Page) =>
  page.locator((page.viewportSize()?.width ?? 0) >= 1040 ? '#tq' : '#sq');

for (const [label, start] of [
  ['the Audiobooks search', '/search?f=audio'],
  ['an unscoped search', '/search'],
] as const) {
  test(`a book suggestion from ${label} opens the audiobook page`, async ({
    page,
  }) => {
    await audiobookOnlyFixtures(page);
    await page.goto(testAppPath(start));
    const box = searchBox(page);
    await box.click();
    await box.pressSequentially('fahrenheit 451', { delay: 20 });
    const list = page.getByRole('listbox', { name: 'Search suggestions' });
    const option = list.getByRole('option', { name: /Fahrenheit 451/ });
    await expect(option).toBeVisible();
    await option.click();
    await expect(page).toHaveURL(/\/book\/OL893415W\?f=audio$/);
    await expect(
      page.getByText('This category is turned off for your account.')
    ).toHaveCount(0);
  });
}
