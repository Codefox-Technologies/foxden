// Runs before hydration. Under a base path (NEXT_PUBLIC_BASE_PATH, the playground's /sign) it
// prefixes the root-relative fetches shared components make; without one it does nothing.
import { installBasePathShim } from "@codefox/shared/http/base-path.ts";

installBasePathShim();
