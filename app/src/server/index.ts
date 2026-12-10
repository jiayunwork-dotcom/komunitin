// Mirage typings are not perfect and sometimes we must use any.
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Registry} from "miragejs";
import { Server } from "miragejs";
import { config } from "src/utils/config";

import SocialServer from "./SocialServer";
import AuthServer from "./AuthServer";
import UUIDIndetityManager from "./UUIDManager";
import AccountingServer from "./AccountingServer";
import NotificationsServer from "./NotificationsServer";
import FilesServer from "./FilesServer";
import type { AnyFactories, AnyModels } from "miragejs/-types";

// Ensure boolean.
const mirageDevEnvironment = config.MOCK_ENVIRONMENT == "development";

 
if (config.MOCK_ENABLE) {
  console.debug(`Mocking server responses with MirageJS, mode ${config.MOCK_ENVIRONMENT}.`);
}

const server = new Server({
  timing : mirageDevEnvironment ? 200 : 0,
  //logging: mirageDevEnvironment,
  logging: true,
  environment: config.MOCK_ENVIRONMENT,
  serializers: {
    ...SocialServer.serializers,
    ...AccountingServer.serializers
  },
  identityManagers: {
    application: UUIDIndetityManager
  } as any,
  models: {
    ...SocialServer.models,
    ...AccountingServer.models
  },
  factories: {
    ...SocialServer.factories,
    ...AccountingServer.factories
  },
  seeds(server) {
    _createAllData(server)
  },
  routes() {
    // Master switch read from the runtime config.js on every page load.
    // This module is bundled only by `quasar dev` (production builds exclude
    // the mirage boot entry), so when MOCK_ENABLE is false every request is
    // passed through to the configured services. Changing config.js and
    // reopening the page re-evaluates this module with the new value; the
    // dev server never needs a restart.
    if (!config.MOCK_ENABLE) {
      this.passthrough(config.AUTH_URL + "/**");
      this.passthrough(config.SOCIAL_URL + "/**");
      this.passthrough(config.ACCOUNTING_URL + "/**");
      this.passthrough(config.NOTIFICATIONS_URL + "/**");
    } else {
      if (config.MOCK_AUTH) {
        AuthServer.routes(this);
      } else {
        this.passthrough(config.AUTH_URL + "/**");
      }
      if (config.MOCK_SOCIAL) {
        SocialServer.routes(this);
      } else {
        this.passthrough(config.SOCIAL_URL + "/**");
      }
      if (config.MOCK_ACCOUNTING) {
        AccountingServer.routes(this);
      } else {
        this.passthrough(config.ACCOUNTING_URL + "/**");
      }
      if (config.MOCK_NOTIFICATIONS) {
        NotificationsServer.routes(this);
      } else {
        this.passthrough(config.NOTIFICATIONS_URL + "/**");
      }
      FilesServer.routes(this);
    }

    // Load the ZXing WASM file from the CDN required for QR scanning.
    this.passthrough("https://fastly.jsdelivr.net/**");

    // Needed because Chrome recognizes that the Mirage Response is not a real response
    // with setting instantiateStreaming to null we fallback to legacy WebAssembly instantiation
    // this works with the Mirage Response, therefore the app can start
    // for more details see: https://github.com/miragejs/miragejs/issues/339
    Object.defineProperty(window.WebAssembly, 'instantiateStreaming', {value: null});
    const oldPassthroughRequests = (this.pretender as any).passthroughRequest.bind(this.pretender);
    (this.pretender as any).passthroughRequest = (verb: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, request: any) => {
      // Needed because responseType is not set correctly in Mirages passthrough
      // for more details see: https://github.com/miragejs/miragejs/issues/1915
      if (verb === 'GET' && path.match(/\.wasm$/)) {
        request.responseType = 'arraybuffer';
      }
      return oldPassthroughRequests(verb, path, request);
    };
  }
});

export default server;

/**
 * To be called from tests that want to load the full dataset.
 */
export function seeds() {
  _createAllData(server);
}

function _createAllData(server: Server<Registry<AnyModels, AnyFactories>>): void {
  SocialServer.seeds(server);
  AccountingServer.seeds(server);
}


