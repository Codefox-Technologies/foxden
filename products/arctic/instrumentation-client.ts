import { installBasePathShim } from "@codefox/shared/http/base-path";
import { installSessionWatch } from "@/lib/session-watch";

// Next runs this before hydration. Under a base path (NEXT_PUBLIC_BASE_PATH, the
// playground's /meet) it prefixes every root-relative fetch, EventSource,
// XMLHttpRequest and sendBeacon, so the app's own `fetch("/api/...")` calls and the
// shared brand components reach this app rather than the origin's root. Without a
// base path it does nothing.
installBasePathShim();

// After it, the watch that sends a tab whose session ended to the sign-in page (lib/session-watch.ts).
installSessionWatch();
