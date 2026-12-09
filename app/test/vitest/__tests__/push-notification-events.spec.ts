import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildPushNotificationEventRequest } from 'app/src/utils/push-notifications'

/**
 * Regression for the notification status requests issued by both the page
 * boot code (src/boot/push-notifications.ts) and the service worker
 * (src-pwa/custom-service-worker.ts). They share
 * buildPushNotificationEventRequest so the addressing and the empty-address
 * guard cannot diverge.
 */
describe('buildPushNotificationEventRequest', () => {
  const attributes = { delivered: '2026-12-09T10:00:00.000Z' }

  it('builds the exact current-deployment PATCH URL and JSON:API body for address A', async () => {
    const request = buildPushNotificationEventRequest(
      'https://notifications-a.deploy.example/notifications',
      'group-a',
      'event-1',
      attributes,
    )

    expect(request).not.toBeNull()
    expect(request?.method).toBe('PATCH')
    expect(request?.url).toBe(
      'https://notifications-a.deploy.example/notifications/group-a/push-notifications/event-1',
    )
    expect(request?.headers.get('Accept')).toBe('application/vnd.api+json')
    expect(request?.headers.get('Content-Type')).toBe('application/vnd.api+json')
    await expect(request?.json()).resolves.toEqual({
      data: {
        type: 'push-notifications',
        id: 'event-1',
        attributes,
      },
    })
  })

  it('builds requests for address B after the deployment config switch', () => {
    const request = buildPushNotificationEventRequest(
      'https://notifications-b.deploy.example',
      'group-b',
      'event-2',
      { clicked: true, clickaction: 'open_route' },
    )

    expect(request?.url).toBe('https://notifications-b.deploy.example/group-b/push-notifications/event-2')
  })

  it('returns null for an empty config.js NOTIFICATIONS_URL so no status request is sent', () => {
    expect(buildPushNotificationEventRequest('', 'group-a', 'event-1', attributes)).toBeNull()
  })

  it('returns null when the address is missing', () => {
    expect(buildPushNotificationEventRequest(undefined as unknown as string, 'g', 'i', {})).toBeNull()
  })

  it('returns null when the group code or notification id is missing', () => {
    const url = 'https://notifications.example/notifications'
    expect(buildPushNotificationEventRequest(url, undefined, 'event-1', {})).toBeNull()
    expect(buildPushNotificationEventRequest(url, 'group', undefined, {})).toBeNull()
    expect(buildPushNotificationEventRequest(url, '', 'event-1', {})).toBeNull()
  })
})

/**
 * Service worker config store: the page pushes the current config to the
 * worker on every load and sw-config persists it in localforage. When the
 * worker is terminated and revived by a push, its module state is fresh and
 * it must restore the last deployment address (B) before issuing its first
 * status request — even if config.js cannot be fetched at that moment.
 *
 * A hoisted Map stands in for IndexedDB and survives vi.resetModules(),
 * which models the new worker realm after termination.
 */
const persistedStore = vi.hoisted(() => new Map<string, unknown>())

vi.mock('localforage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => (persistedStore.has(key) ? persistedStore.get(key) : null)),
    setItem: vi.fn(async (key: string, value: unknown) => {
      persistedStore.set(key, value)
      return value
    }),
    removeItem: vi.fn(async (key: string) => {
      persistedStore.delete(key)
    }),
    clear: vi.fn(async () => {
      persistedStore.clear()
    }),
    createInstance: vi.fn(() => null),
  },
}))

async function freshWorkerConfig() {
  // Drop the evaluated sw-config/config modules; the hoisted storage remains.
  vi.resetModules()
  return await import('app/src-pwa/sw-config')
}

describe('service worker config persistence across worker restarts', () => {
  const savedTestUrl = process.env.NOTIFICATIONS_URL

  beforeEach(() => {
    persistedStore.clear()
  })

  it('restores address B after a simulated worker termination and revival', async () => {
    let swConfig = await freshWorkerConfig()
    await swConfig.setConfig({
      NOTIFICATIONS_URL: 'https://notifications-b.deploy.example/notifications',
    })
    expect(persistedStore.get('app-config')).toMatchObject({
      NOTIFICATIONS_URL: 'https://notifications-b.deploy.example/notifications',
    })

    // New worker realm: in-memory config is gone, only persisted storage remains.
    swConfig = await freshWorkerConfig()
    const config = await swConfig.getConfig()

    expect(config.NOTIFICATIONS_URL).toBe('https://notifications-b.deploy.example/notifications')
  })

  it('restores an explicit empty address as disabled after restart', async () => {
    let swConfig = await freshWorkerConfig()
    await swConfig.setConfig({ NOTIFICATIONS_URL: 'https://notifications-b.deploy.example' })

    // config.js switched to the empty string and the reopened page pushed it.
    swConfig = await freshWorkerConfig()
    await swConfig.setConfig({ NOTIFICATIONS_URL: '' })

    swConfig = await freshWorkerConfig()
    const config = await swConfig.getConfig()
    expect(config.NOTIFICATIONS_URL).toBe('')
  })

  it('has no notification address on a freshly installed site with no config.js', async () => {
    // The production bundle has no build-time fallback for this key (see
    // build-env.spec); emulate that by removing the .env.test fallback.
    delete process.env.NOTIFICATIONS_URL
    try {
      const swConfig = await freshWorkerConfig()
      const config = await swConfig.getConfig()
      expect(persistedStore.size).toBe(0)
      expect(config.NOTIFICATIONS_URL).toBe('')
    } finally {
      if (savedTestUrl !== undefined) {
        process.env.NOTIFICATIONS_URL = savedTestUrl
      }
    }
  })
})
