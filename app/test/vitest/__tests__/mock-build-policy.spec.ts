import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createRuntimeConfigMiddleware,
  RUNTIME_CONFIG_PATHNAME,
} from 'app/build-tools/vite-plugin-runtime-config'
import {
  isMockEnvKey,
  shouldIncludeMirageBoot,
  stripMockEnv,
} from 'app/build-tools/mock-build-policy'

const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const TEMPLATE_PATH = join(APP_DIR, 'public', 'config.template.js')
const QUASAR_CONFIG_PATH = join(APP_DIR, 'quasar.config.ts')
const NGINX_CONF_PATH = join(APP_DIR, 'docker', 'localhost.conf')
const MIRAGE_SERVER_PATH = join(APP_DIR, 'src', 'server', 'index.ts')

describe('mock build policy', () => {
  it('recognizes every MOCK_* environment key', () => {
    for (const key of ['MOCK_ENABLE', 'MOCK_ENVIRONMENT', 'MOCK_ACCOUNTING', 'MOCK_SOCIAL']) {
      expect(isMockEnvKey(key)).toBe(true)
    }
    for (const key of ['ACCOUNTING_URL', 'SOCIAL_URL', 'APP_VERSION', 'OTHER']) {
      expect(isMockEnvKey(key)).toBe(false)
    }
  })

  it('strips MOCK_* build environment values while keeping service configuration', () => {
    const env = {
      MOCK_ENABLE: 'true',
      MOCK_ENVIRONMENT: 'fictional-marker-that-must-not-ship',
      MOCK_ACCOUNTING: 'true',
      ACCOUNTING_URL: 'http://accounting.example',
      SOCIAL_URL: 'http://social.example',
      APP_VERSION: '1.3.0',
      PATH: '/usr/bin',
    }
    expect(stripMockEnv(env)).toEqual({
      ACCOUNTING_URL: 'http://accounting.example',
      SOCIAL_URL: 'http://social.example',
      APP_VERSION: '1.3.0',
      PATH: '/usr/bin',
    })
    // Quasar invokes envFilter with undefined when no .env files exist.
    expect(stripMockEnv(undefined)).toEqual({})
    expect(stripMockEnv(null)).toEqual({})
  })

  it('includes the Mirage boot only in the dev server, never in production builds', () => {
    expect(shouldIncludeMirageBoot({ dev: true })).toBe(true)
    expect(shouldIncludeMirageBoot({ dev: false })).toBe(false)
    expect(shouldIncludeMirageBoot({})).toBe(false)
  })
})

describe('runtime config dev middleware', () => {
  let publicDir: string

  afterEach(() => {
    if (publicDir) {
      rmSync(publicDir, { recursive: true, force: true })
    }
  })

  const invoke = (url: string, fileBody?: string) => {
    publicDir = mkdtempSync(join(tmpdir(), 'komunitin-config-'))
    if (fileBody !== undefined) {
      writeFileSync(join(publicDir, 'config.js'), fileBody)
    }
    const middleware = createRuntimeConfigMiddleware(publicDir)
    const headers: Record<string, string> = {}
    const chunks: Buffer[] = []
    let nextCalled = false
    const req = { url }
    const res = {
      setHeader: (name: string, value: string) => {
        headers[name.toLowerCase()] = value
      },
      end: (data: Buffer | string) => {
        chunks.push(Buffer.from(data))
      },
    }
    middleware(req, res, () => {
      nextCalled = true
    })
    return {
      body: Buffer.concat(chunks).toString('utf8'),
      headers,
      nextCalled,
    }
  }

  it(`serves ${RUNTIME_CONFIG_PATHNAME} from disk with no-cache headers`, () => {
    const body = 'window.__KOMUNITIN_APP_CONFIG__ = { ACCOUNTING_URL: "http://a" };'
    const result = invoke('/config.js', body)
    expect(result.nextCalled).toBe(false)
    expect(result.body).toBe(body)
    expect(result.headers['content-type']).toContain('text/javascript')
    expect(result.headers['cache-control']).toBe('no-cache')
    expect(result.headers['content-length']).toBe(String(Buffer.byteLength(body)))
  })

  it('reads edited config.js content on every request without restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'komunitin-config-live-'))
    publicDir = dir
    const middleware = createRuntimeConfigMiddleware(dir)
    writeFileSync(join(dir, 'config.js'), 'first')
    const call = () => {
      const chunks: Buffer[] = []
      let ended = false
      middleware(
        { url: '/config.js?v=stamp' },
        {
          setHeader: () => {},
          end: (data: Buffer | string) => {
            chunks.push(Buffer.from(data))
            ended = true
          },
        },
        () => {},
      )
      expect(ended).toBe(true)
      return Buffer.concat(chunks).toString('utf8')
    }
    expect(call()).toBe('first')
    writeFileSync(join(dir, 'config.js'), 'second-with-MOCK_ENABLE-true')
    expect(call()).toBe('second-with-MOCK_ENABLE-true')
  })

  it('cache-busting query strings do not affect the path match', () => {
    const result = invoke('/config.js?v=1700000000000', 'ok')
    expect(result.body).toBe('ok')
  })

  it('delegates to the next middleware for other paths and missing config.js', () => {
    const other = invoke('/assets/index.js', 'x')
    expect(other.nextCalled).toBe(true)
    expect(other.body).toBe('')

    const missing = invoke('/config.js')
    expect(missing.nextCalled).toBe(true)
    expect(missing.body).toBe('')
  })

  it('ignores requests without a url', () => {
    publicDir = mkdtempSync(join(tmpdir(), 'komunitin-config-'))
    const middleware = createRuntimeConfigMiddleware(publicDir)
    let nextCalled = false
    middleware({ url: undefined }, { setHeader: () => {}, end: () => {} }, () => {
      nextCalled = true
    })
    expect(nextCalled).toBe(true)
  })
})

describe('mock exclusion repository wiring', () => {
  it('the Docker config template declares no MOCK_ items', () => {
    const template = readFileSync(TEMPLATE_PATH, 'utf8')
    const keys = [...template.matchAll(/^\s*([A-Z0-9_]+):/gm)].map((match) => match[1])
    expect(keys).toContain('ACCOUNTING_URL')
    expect(keys).toContain('SOCIAL_URL')
    expect(keys.some((key) => key.startsWith('MOCK_'))).toBe(false)
    expect(template).not.toContain('${MOCK_')
  })

  it('quasar.config gates the mirage boot on dev mode and strips MOCK env', () => {
    const config = readFileSync(QUASAR_CONFIG_PATH, 'utf8')
    expect(config).toContain("shouldIncludeMirageBoot(ctx)")
    expect(config).toContain('stripMockEnv(process.env)')
    expect(config).toContain('envFilter')
    expect(config).toContain('vitePluginRuntimeConfig()')
    // The old build-time switch that let MOCK_ENABLE=true builds ship Mirage
    // must be gone.
    expect(config).not.toContain('process.env.MOCK_ENABLE === "true" ? ["mirage"]')
  })

  it('the Mirage server gates every route on the runtime MOCK_ENABLE switch', () => {
    const serverSource = readFileSync(MIRAGE_SERVER_PATH, 'utf8')
    expect(serverSource).toContain('if (!config.MOCK_ENABLE)')
    // When the master switch is off all four service bases are passthrough.
    const gateBlock = serverSource.slice(serverSource.indexOf('routes()'), serverSource.indexOf('routes()') + 1200)
    expect(gateBlock).toContain('this.passthrough(config.ACCOUNTING_URL + "/**")')
    expect(gateBlock).toContain('this.passthrough(config.SOCIAL_URL + "/**")')
  })

  it('the Docker nginx config revalidates config.js', () => {
    const conf = readFileSync(NGINX_CONF_PATH, 'utf8')
    expect(conf).toContain('location = /config.js')
    expect(conf).toContain('Cache-Control "no-cache"')
  })
})
