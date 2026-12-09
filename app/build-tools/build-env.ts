/**
 * Build-time environment variables exposed to the Quasar UI bundle and to
 * the esbuild-compiled service worker through `build.env` (see
 * quasar.config.ts).
 *
 * Every key returned here is textually replaced inside the shipped bundles,
 * so deployment-specific values must not be taken from the build process in
 * production. `NOTIFICATIONS_URL` is runtime configuration: in production it
 * is provided by `config.js`, generated from `public/config.template.js` by
 * the container entrypoint, and read by `src/utils/config.ts` (page) and
 * `src-pwa/sw-config.ts` (service worker). Keeping it out of the production
 * define guarantees that a notification address present in the build
 * process can never be embedded into the page chunks, `sw.js` or their
 * source maps. In development (`quasar dev`) there is no generated
 * `config.js`, so the process value (for example from `.env.test`) is
 * preserved for local development.
 */
export interface BuildEnvOptions {
  /** True for `quasar dev`, false for `quasar build`. */
  dev: boolean
  /** `process.env` of the Quasar config process. */
  processEnv: Record<string, string | undefined>
  /** Version baked into `APP_VERSION`. */
  appVersion: string
}

export function getBuildEnv({ dev, processEnv, appVersion }: BuildEnvOptions): Record<string, string> {
  const env: Record<string, string> = { APP_VERSION: appVersion }

  for (const [key, value] of Object.entries(processEnv)) {
    if (value === undefined) {
      continue
    }
    // The notification endpoint is supplied at runtime by config.js in
    // production builds; never bake the build-process value into artifacts.
    if (!dev && key === 'NOTIFICATIONS_URL') {
      continue
    }
    env[key] = value
  }

  return env
}
