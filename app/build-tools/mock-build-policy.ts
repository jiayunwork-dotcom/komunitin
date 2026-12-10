/**
 * Build-time policy for the local Mirage mock layer.
 *
 * Mocking is a development-only runtime capability:
 *  - In `pnpm dev` the Mirage boot chunk stays in the dev bundle so the
 *    runtime `config.js` switches (`MOCK_ENABLE`, `MOCK_ACCOUNTING`, ...)
 *    can toggle interception on page reload without restarting the server.
 *  - In `pnpm build` (production PWA) the whole Mirage graph — miragejs,
 *    faker, factories and seeded test data — must never be emitted to
 *    `dist/pwa`, even when the build process itself carries `MOCK_*`
 *    variables (for example `MOCK_ENABLE=true MOCK_ENVIRONMENT=<marker>`).
 *
 * The `MOCK_*` variables are runtime controls read from `config.js` by
 * `src/utils/config.ts` and `src/server/index.ts`; their build-time values
 * (including fictional markers) must never be baked into the bundle.
 */

export const MOCK_ENV_PREFIX = 'MOCK_'

export function isMockEnvKey(key: string): boolean {
  return key.startsWith(MOCK_ENV_PREFIX)
}

/** Remove every `MOCK_*` key from an environment object handed to Vite/Quasar. */
export function stripMockEnv<T extends Record<string, unknown>>(
  env: T | undefined | null,
): Partial<T> {
  return Object.fromEntries(
    Object.entries(env ?? {}).filter(([key]) => !isMockEnvKey(key)),
  ) as Partial<T>
}

/**
 * Whether the Mirage boot module is added to the Quasar boot list.
 *
 * Only the dev server includes it: the mock transport is then gated at
 * runtime by `config.MOCK_ENABLE`. Production builds always exclude the
 * boot entry, so no mock chunk, map or precache entry can be published.
 */
export function shouldIncludeMirageBoot(ctx: { dev?: boolean }): boolean {
  return ctx.dev === true
}

/**
 * Literal signatures unique to the Mirage mock graph (server bootstrap
 * log and repository seed/test data). Artifact regression tests scan the
 * published assets for them to prove mock code and data are absent.
 */
export const MOCK_ARTIFACT_SIGNATURES = [
  'Mocking server responses with MirageJS',
  'empty@example.com',
  'Mock topup',
  'https://files.example/',
] as const
