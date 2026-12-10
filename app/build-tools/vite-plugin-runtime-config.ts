/**
 * Dev-only Vite plugin that serves the runtime `public/config.js` with
 * revalidation headers and straight from disk.
 *
 * The local mock workflow edits `public/config.js` while the same
 * `pnpm dev` server keeps running and reopens the page between edits
 * (for example flipping `MOCK_ENABLE`). Vite's public middleware snapshots
 * the public directory at startup and serves files with an ETag but no
 * `Cache-Control`, which can make a reopened page reuse a stale config.
 * This middleware always reads the current file and forces revalidation,
 * so every page load picks up the configured addresses and mock switches.
 *
 * The plugin is `serve`-only: production builds are unaffected and the
 * Docker/nginx delivery of `config.js` is handled by `docker/localhost.conf`.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin, ViteDevServer } from 'vite'

export const RUNTIME_CONFIG_PATHNAME = '/config.js'

type ConnectMiddleware = (
  req: { url?: string },
  res: {
    setHeader: (name: string, value: string) => void
    end: (data: Buffer | string) => void
  },
  next: () => void,
) => void

/**
 * Builds the Connect middleware that serves `config.js` from the Vite
 * public directory. Exported for unit testing without starting a server.
 */
export function createRuntimeConfigMiddleware(publicDir: string): ConnectMiddleware {
  return (req, res, next) => {
    if (!req.url) {
      next()
      return
    }
    let pathname: string
    try {
      pathname = new URL(req.url, 'http://localhost').pathname
    } catch {
      next()
      return
    }
    if (pathname !== RUNTIME_CONFIG_PATHNAME) {
      next()
      return
    }

    const configPath = join(publicDir, 'config.js')
    if (!existsSync(configPath)) {
      next()
      return
    }

    const body = readFileSync(configPath)
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
    // Revalidate on every use; content changes are visible on the next
    // page open without restarting the dev server.
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('Content-Length', String(body.length))
    res.end(body)
  }
}

export function vitePluginRuntimeConfig(): Plugin {
  return {
    name: 'vite-plugin-runtime-config',
    apply: 'serve',
    configureServer(server: ViteDevServer) {
      server.middlewares.use(createRuntimeConfigMiddleware(server.config.publicDir))
    },
  }
}
