/**
 * `/m/<title-slug>-<id-suffix>` — the shareable meeting URL. The actual UI is
 * a single client-side SPA (see `app/page.tsx`) that reads the pathname on
 * mount and picks the initial selection from either this form or the legacy
 * `/?meeting=<id>` query. Rendering the SAME component here means the whole
 * app is available at both URLs without a redirect (which would show
 * `?meeting=…` in the address bar and defeat the "nice URL" point).
 *
 * The slug isn't validated at the server layer — an unresolvable slug
 * gracefully falls through to "no meeting selected" (Welcome screen) inside
 * the SPA, which is the same state as visiting `/` directly.
 */
export { default } from "../../page";
