/**
 * Boots the PRODUCTION bundle in a real browser. Unit tests can't import
 * App.tsx / main.tsx, so this is the only check that the shipped bundle
 * (vite/rolldown output, React + ReactDOM, MUI + emotion, firebase, FullStory)
 * actually starts and renders. It's the functional check for frontend
 * runtime-dependency bumps and lockfile maintenance.
 *
 * Hermetic: every non-localhost request is aborted, so Firebase, FullStory
 * and fonts never hit the network.
 */
import { expect, test } from '@playwright/test'

const isLocal = (url: string) =>
  ['localhost', '127.0.0.1'].includes(new URL(url).hostname)

test.beforeEach(async ({ page }) => {
  await page.route('**/*', (route) =>
    isLocal(route.request().url()) ? route.continue() : route.abort(),
  )
})

test('boots to the signed-out landing page without uncaught errors', async ({
  page,
}) => {
  const pageErrors: Error[] = []
  page.on('pageerror', (err) => pageErrors.push(err))

  await page.goto('/')

  await expect(page).toHaveTitle('Weather Calendar by Raodix')
  // Firebase Auth resolved "no user" -> Login rendered (not the spinner)
  await expect(
    page.getByRole('button', { name: 'Log in with Google' }),
  ).toBeVisible()
  await expect(
    page.getByText('Log in to setup your weather calendar'),
  ).toBeVisible()
  await expect(page.getByText('Your Weather, Your Calendar')).toBeVisible()
  await expect(page.getByAltText('Weather Calendar Logo')).toBeVisible()
  await expect(page.getByRole('link', { name: /Star on Github/ })).toBeVisible()

  // MUI dark theme + CssBaseline applied, i.e. emotion injected styles
  const background = await page.evaluate(
    () => getComputedStyle(document.body).backgroundColor,
  )
  expect(background).toBe('rgb(18, 18, 18)')

  expect(pageErrors).toEqual([])
})

test('login button starts the Firebase Auth redirect flow', async ({
  page,
}) => {
  // Before redirecting, the Auth SDK checks the page's origin against the
  // project's authorized domains. Answer that one Google API call.
  await page.route(
    'https://identitytoolkit.googleapis.com/v1/projects?**',
    (route) =>
      route.fulfill({
        json: {
          projectId: 'demo-weather-cal',
          authorizedDomains: ['localhost'],
        },
      }),
  )
  const authRequest = page.waitForRequest((req) =>
    req.url().startsWith('https://demo-weather-cal.firebaseapp.com/__/auth/'),
  )

  await page.goto('/')
  await page.getByRole('button', { name: 'Log in with Google' }).click()

  const handler = new URL((await authRequest).url())
  expect(handler.pathname).toBe('/__/auth/handler')
  expect(handler.searchParams.get('apiKey')).toBe('smoke-test-api-key')
  expect(handler.searchParams.get('providerId')).toBe('google.com')
})
