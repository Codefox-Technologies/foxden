// Must run before hydration. Under a base path (NEXT_PUBLIC_BASE_PATH) it prefixes the root-relative fetches
// shared components make.
import { installBasePathShim } from "@codefox/shared/http/base-path.ts";

installBasePathShim();
