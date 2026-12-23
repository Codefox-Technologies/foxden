import { installBasePathShim } from "@codefox/shared/http/base-path";
import { installSessionWatch } from "@/lib/session-watch";

// Must run before hydration: under a base path it prefixes every root-relative fetch, EventSource,
// XMLHttpRequest and sendBeacon. Without one it does nothing.
installBasePathShim();

// After the shim, so its requests are prefixed too.
installSessionWatch();
