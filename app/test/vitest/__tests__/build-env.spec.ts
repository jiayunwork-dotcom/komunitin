import { describe, expect, it } from 'vitest'
import { getBuildEnv } from 'app/build-tools/build-env'

/**
 * Regression for the notification-address leak: the build-process
 * NOTIFICATIONS_URL must not reach the bundle defines of a production build
 * (the same env object feeds both the UI Vite build and the esbuild
 * service-worker compile in quasar.config.ts). Development keeps it so
 * `pnpm run dev` can source the address from the dev process environment.
 */
describe('getBuildEnv notification URL handling', () => {
  it('strips NOTIFICATIONS_URL from the production build env while keeping other variables', () => {
    const env = getBuildEnv({
      dev: false,
      processEnv: {
        ...process.env,
        NOTIFICATIONS_URL: 'https://build-canary.example.invalid/secret-notifications',
      },
      appVersion: '1.3.0',
    })

    expect(env.NOTIFICATIONS_URL).toBeUndefined()
    expect('NOTIFICATIONS_URL' in env).toBe(false)
    expect(env.APP_VERSION).toBe('1.3.0')
    // Unrelated build variables are still forwarded.
    expect(env.PATH).toBe(process.env.PATH)
  })

  it('preserves NOTIFICATIONS_URL in development', () => {
    const env = getBuildEnv({
      dev: true,
      processEnv: { NOTIFICATIONS_URL: 'http://localhost:8080/notifications' },
      appVersion: '1.3.0',
    })

    expect(env.NOTIFICATIONS_URL).toBe('http://localhost:8080/notifications')
    expect(env.APP_VERSION).toBe('1.3.0')
  })

  it('does not introduce NOTIFICATIONS_URL when the build process has none', () => {
    const env = getBuildEnv({
      dev: false,
      processEnv: { SOME_OTHER_VAR: 'value' },
      appVersion: '0.0.0',
    })

    expect('NOTIFICATIONS_URL' in env).toBe(false)
    expect(env.SOME_OTHER_VAR).toBe('value')
  })
})
