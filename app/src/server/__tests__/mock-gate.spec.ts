/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Regression tests for the runtime MOCK_ENABLE master switch in
 * src/server/index.ts.
 *
 * The dev workflow toggles `public/config.js` and reopens the page without
 * restarting `pnpm dev`. A reopened page is a fresh JS context that re-reads
 * `window.__KOMUNITIN_APP_CONFIG__` and re-evaluates the Mirage module. These
 * tests simulate that with `vi.resetModules()` + dynamic imports against the
 * real Mirage server and route registry.
 */

const ACCOUNTING_URL = "http://accounting-configured.example/accounting";
const SOCIAL_URL = "http://social-configured.example/social";
const AUTH_URL = "http://auth-configured.example/oauth2";
const NOTIFICATIONS_URL = "http://notifications-configured.example";

function setRuntimeConfig(overrides: Record<string, string>): void {
  window.__KOMUNITIN_APP_CONFIG__ = {
    OAUTH_CLIENTID: "komunitin-app",
    MOCK_ENABLE: "false",
    MOCK_ENVIRONMENT: "development",
    MOCK_AUTH: "false",
    MOCK_ACCOUNTING: "false",
    MOCK_SOCIAL: "false",
    MOCK_NOTIFICATIONS: "false",
    AUTH_URL,
    ACCOUNTING_URL,
    SOCIAL_URL,
    FILES_URL: "http://files-configured.example/files",
    NOTIFICATIONS_URL,
    ...overrides,
  };
}

async function loadMirageServer() {
  // Simulate a fresh page context: discard the evaluated module so the
  // config singleton and the Mirage server are rebuilt from the current
  // window config.
  vi.resetModules();
  return import("../index");
}

function getPassthroughSentinel(server: any) {
  return server.pretender.passthrough;
}

/** Resolves the registered GET handler for a full request URL. */
function registeredGetHandler(server: any, url: string): unknown {
  const pathname = new URL(url).pathname;
  const matches = server.pretender.hosts.forURL(url).GET.recognize(pathname) ?? [];
  return matches[0]?.handler;
}

describe("Mirage runtime master switch (config.js driven)", () => {
  const servers: Array<{ shutdown: () => void }> = [];

  afterEach(() => {
    while (servers.length) {
      servers.pop()?.shutdown();
    }
    vi.resetModules();
    delete window.__KOMUNITIN_APP_CONFIG__;
  });

  it("forwards every service to its configured URL when MOCK_ENABLE is false", async () => {
    setRuntimeConfig({ MOCK_ENABLE: "false" });
    const mod = await loadMirageServer();
    servers.push(mod.default);

    const passthrough = getPassthroughSentinel(mod.default);
    const urls = [
      `${ACCOUNTING_URL}/GRP0/currency`,
      `${SOCIAL_URL}/GRP0`,
      `${AUTH_URL}/token`,
      `${NOTIFICATIONS_URL}/code/push-notifications/1`,
    ];
    for (const url of urls) {
      const handler = registeredGetHandler(mod.default, url);
      expect(
        handler,
        `GET ${url} must be a passthrough route`,
      ).toBe(passthrough);
    }
  });

  it("mocks accounting per MOCK_ACCOUNTING while social stays passthrough when enabled", async () => {
    setRuntimeConfig({
      MOCK_ENABLE: "true",
      // The browser dev server runs the Mirage "development" environment
      // (config.js omits/set MOCK_ENVIRONMENT), where the repository seeds
      // run automatically at server construction.
      MOCK_ENVIRONMENT: "development",
      MOCK_AUTH: "false",
      MOCK_ACCOUNTING: "true",
      MOCK_SOCIAL: "false",
      MOCK_NOTIFICATIONS: "false",
    });
    const mod = await loadMirageServer();
    servers.push(mod.default);

    const passthrough = getPassthroughSentinel(mod.default);

    // Social keeps going to the configured service (no Mirage handler).
    const socialHandler = registeredGetHandler(mod.default, `${SOCIAL_URL}/GRP0`);
    expect(socialHandler).toBe(passthrough);

    // Accounting has a real repository mock handler for the seeded GRP0
    // currency, registered against the current ACCOUNTING_URL.
    const accountingUrl = `${ACCOUNTING_URL}/GRP0/currency`;
    const accountingHandler = registeredGetHandler(mod.default, accountingUrl);
    expect(accountingHandler).not.toBe(passthrough);
    expect(typeof accountingHandler).toBe("function");

    // The first accounting request receives the repository's existing mock
    // response (seeded by SocialServer/AccountingServer) with links pointing
    // at the configured accounting address.
    const response = await fetch(accountingUrl);
    expect(response.ok).toBe(true);
    const body = await response.json();
    expect(body.data.type).toBe("currencies");
    expect(body.data.id).toBeTruthy();
    expect(body.links?.self ?? body.data.links?.self).toBe(`${ACCOUNTING_URL}/GRP0/currency`);
  });

  it("restores direct routing for all services after MOCK_ENABLE flips back to false", async () => {
    // First "page open": mocks enabled with accounting on.
    setRuntimeConfig({
      MOCK_ENABLE: "true",
      MOCK_ENVIRONMENT: "test",
      MOCK_ACCOUNTING: "true",
      MOCK_SOCIAL: "false",
    });
    const enabled = await loadMirageServer();
    servers.push(enabled.default);
    expect(typeof registeredGetHandler(enabled.default, `${ACCOUNTING_URL}/GRP0/currency`)).toBe("function");
    enabled.default.shutdown();
    servers.pop();

    // Second "page open" in the same dev server process: only the master
    // switch changed back to false in config.js.
    setRuntimeConfig({ MOCK_ENABLE: "false" });
    const disabled = await loadMirageServer();
    servers.push(disabled.default);
    const passthrough = getPassthroughSentinel(disabled.default);
    expect(registeredGetHandler(disabled.default, `${ACCOUNTING_URL}/GRP0/currency`)).toBe(passthrough);
    expect(registeredGetHandler(disabled.default, `${SOCIAL_URL}/GRP0`)).toBe(passthrough);
  });
});
