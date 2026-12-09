import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * Regression for runtime notification configuration semantics.
 *
 * The page reads `window.__KOMUNITIN_APP_CONFIG__` (the deployed config.js)
 * while the build-time `process.env.NOTIFICATIONS_URL` is only a development
 * /test fallback. Two properties are critical for the deployment scenarios:
 *  - config.js address A/B always wins over any build-time value;
 *  - an explicit empty string disables notifications instead of falling back
 *    to the build-time address (which would leak a build-process URL into
 *    the empty-config deployment).
 */
async function loadConfigModule() {
  // Each call simulates a fresh page/worker module evaluation.
  vi.resetModules()
  return await import('app/src/utils/config')
}

describe('runtime NOTIFICATIONS_URL resolution', () => {
  afterEach(() => {
    delete window.__KOMUNITIN_APP_CONFIG__
    vi.resetModules()
  })

  it('the vitest environment provides the .env.test build-time fallback', () => {
    // test/vitest/setup.ts loads .env.test before the specs.
    expect(process.env.NOTIFICATIONS_URL).toBe('http://localhost:8080/notifications')
  })

  it('prefers the config.js address A over the build-process value', async () => {
    window.__KOMUNITIN_APP_CONFIG__ = {
      NOTIFICATIONS_URL: 'https://notifications-a.deploy.example/notifications',
    }

    const { config } = await loadConfigModule()

    expect(config.NOTIFICATIONS_URL).toBe('https://notifications-a.deploy.example/notifications')
  })

  it('picks up address B after config.js is changed and the page is reopened', async () => {
    window.__KOMUNITIN_APP_CONFIG__ = {
      NOTIFICATIONS_URL: 'https://notifications-a.deploy.example/notifications',
    }
    const first = await loadConfigModule()
    expect(first.config.NOTIFICATIONS_URL).toBe('https://notifications-a.deploy.example/notifications')

    // Same production build, new config.js content, fresh page evaluation.
    window.__KOMUNITIN_APP_CONFIG__ = {
      NOTIFICATIONS_URL: 'https://notifications-b.deploy.example/notifications',
    }
    const second = await loadConfigModule()
    expect(second.config.NOTIFICATIONS_URL).toBe('https://notifications-b.deploy.example/notifications')
  })

  it('treats an explicit empty string as "no address" instead of using the build fallback', async () => {
    window.__KOMUNITIN_APP_CONFIG__ = { NOTIFICATIONS_URL: '' }

    const { config } = await loadConfigModule()

    expect(config.NOTIFICATIONS_URL).toBe('')
  })

  it('falls back to the build-process value when config.js is not loaded', async () => {
    delete window.__KOMUNITIN_APP_CONFIG__

    const { config } = await loadConfigModule()

    expect(config.NOTIFICATIONS_URL).toBe(process.env.NOTIFICATIONS_URL)
  })

  it('falls back when the config object exists but omits the key', async () => {
    window.__KOMUNITIN_APP_CONFIG__ = { OTHER_KEY: 'value' } as Record<string, string>

    const { config } = await loadConfigModule()

    expect(config.NOTIFICATIONS_URL).toBe(process.env.NOTIFICATIONS_URL)
  })

  it('setConfig updates the singleton used by the service worker message path', async () => {
    delete window.__KOMUNITIN_APP_CONFIG__
    const { config, setConfig } = await loadConfigModule()

    setConfig({ NOTIFICATIONS_URL: 'https://notifications-b.deploy.example/notifications' })
    expect(config.NOTIFICATIONS_URL).toBe('https://notifications-b.deploy.example/notifications')

    setConfig({ NOTIFICATIONS_URL: '' })
    expect(config.NOTIFICATIONS_URL).toBe('')
  })
})
