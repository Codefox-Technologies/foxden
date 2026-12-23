# Third-party material in Admin

Admin's own code is Apache-2.0 ([LICENSE](LICENSE)). What it ships from others keeps its own licence, listed here.
[THIRD_PARTY_REVIEW.md](../../../../THIRD_PARTY_REVIEW.md) at the root of the repository covers the whole suite.

## Licences that ask more than credit

- **libvips** (`@img/sharp-libvips-*`), the image library behind Next.js's `sharp`, is LGPL-3.0-or-later. It is an
  unmodified shared library, loaded at run time; its source is at https://github.com/libvips/libvips.
- **lightningcss** is MPL-2.0, used unmodified; its source is at https://github.com/parcel-bundler/lightningcss.
- **jszip** is MIT or GPL-3.0-or-later; Admin uses it under MIT.
- **caniuse-lite** is CC-BY-4.0, browser data from https://caniuse.com.

## Fonts

Sora, Source Sans 3 and Fragment Mono, from `packages/brand/scripts/fonts/`, each under the SIL Open Font License
1.1 with its licence beside it.

## Other companies' logos

These marks belong to their owners. Admin shows each only to name the product it stands for:

- the agent clients on **Connect your assistant** (`public/logos/clients/`): Anthropic, Claude, OpenAI, Gemini,
  DeepSeek, Cursor, Windsurf, Cline, VS Code, Antigravity, Hermes and OpenClaw;
- Google and Microsoft, on the buttons that sign in with them (`packages/brand/react/icons.tsx`).

Admin's own marks and the other Foxden apps' marks (`public/brand/`, `packages/brand/react/`, `src/app/icon.svg`) are
Codefox's trademarks, not covered by Apache-2.0 (TRADEMARKS.md at the root of the repository).

## The shell

`foxden_shell` runs its scripts with **just-bash** 3.6.5 (Apache-2.0, https://github.com/vercel-labs/just-bash), which
`scripts/build-shell.mjs` puts into one file of the image, unmodified, with what it is built from: `sprintf-js` 1.1.3
and `diff` 8.0.4 (BSD-3-Clause), `@mixmark-io/domino` 2.3.0 (BSD-2-Clause and MIT), `turndown` 7.2.5 and `seek-bzip`
2.0.0 (MIT), and the packages just-bash's own published files already contain. Its optional SQLite, Python, JavaScript
and network parts are not shipped.

## Packages

Every package Admin's server runs with in production, with the licence its own `package.json` declares (from
`npm query .prod` on the installed tree, 95 packages on 18 Nov 2026). Packages used only to build and test
Admin are not listed.

| Package | Version | Licence |
|---|---|---|
| `@alloc/quick-lru` | 5.2.0 | MIT |
| `argparse` | 1.0.10 | MIT |
| `@auth/core` | 0.41.3 | ISC |
| `base64-js` | 1.5.1 | MIT |
| `baseline-browser-mapping` | 2.11.5 | Apache-2.0 |
| `@borewit/text-codec` | 0.2.3 | MIT |
| `caniuse-lite` | 1.0.30001806 | CC-BY-4.0 |
| `client-only` | 0.0.1 | MIT |
| `core-util-is` | 1.0.3 | MIT |
| `debug` | 4.4.3 | MIT |
| `detect-libc` | 2.1.2 | Apache-2.0 |
| `dingbat-to-unicode` | 1.0.2 | BSD-2-Clause |
| `drizzle-orm` | 0.45.4 | Apache-2.0 |
| `duck` | 0.1.12 | BSD |
| `enhanced-resolve` | 5.24.4 | MIT |
| `file-type` | 22.3.0 | MIT |
| `graceful-fs` | 4.2.11 | ISC |
| `ieee754` | 1.2.1 | BSD-3-Clause |
| `@img/colour` | 1.1.0 | MIT |
| `@img/sharp-libvips-linux-x64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-libvips-linuxmusl-x64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-linux-x64` | 0.35.5 | Apache-2.0 |
| `@img/sharp-linuxmusl-x64` | 0.35.5 | Apache-2.0 |
| `immediate` | 3.0.6 | MIT |
| `inherits` | 2.0.4 | ISC |
| `isarray` | 1.0.0 | MIT |
| `jiti` | 2.7.0 | MIT |
| `jose` | 6.2.15 | MIT |
| `@jridgewell/gen-mapping` | 0.3.13 | MIT |
| `@jridgewell/remapping` | 2.3.5 | MIT |
| `@jridgewell/resolve-uri` | 3.1.2 | MIT |
| `@jridgewell/sourcemap-codec` | 1.5.5 | MIT |
| `@jridgewell/trace-mapping` | 0.3.31 | MIT |
| `jszip` | 3.10.2 | (MIT OR GPL-3.0-or-later) |
| `lie` | 3.3.0 | MIT |
| `lightningcss` | 1.32.0 | MPL-2.0 |
| `lightningcss-linux-x64-gnu` | 1.32.0 | MPL-2.0 |
| `lightningcss-linux-x64-musl` | 1.32.0 | MPL-2.0 |
| `lop` | 0.4.2 | BSD-2-Clause |
| `magic-string` | 0.30.21 | MIT |
| `ms` | 2.1.3 | MIT |
| `nanoid` | 3.3.20 | MIT |
| `next` | 16.4.5 | MIT |
| `next-auth` | 5.0.0-beta.32 | ISC |
| `@next/env` | 16.4.5 | MIT |
| `@next/swc-linux-x64-gnu` | 16.4.5 | MIT |
| `@next/swc-linux-x64-musl` | 16.4.5 | MIT |
| `oauth4webapi` | 3.8.8 | MIT |
| `option` | 0.2.4 | BSD-2-Clause |
| `pako` | 1.0.11 | (MIT AND Zlib) |
| `@panva/hkdf` | 1.2.1 | MIT |
| `picocolors` | 1.1.1 | ISC |
| `playwright` | 1.64.1 | Apache-2.0 |
| `playwright-core` | 1.64.1 | Apache-2.0 |
| `@playwright/test` | 1.64.1 | Apache-2.0 |
| `postcss` | 8.5.23 | MIT |
| `postcss` | 8.5.24 | MIT |
| `postgres` | 3.4.9 | Unlicense |
| `preact` | 10.24.3 | MIT |
| `preact-render-to-string` | 6.5.11 | MIT |
| `process-nextick-args` | 2.0.1 | MIT |
| `react` | 19.3.1 | MIT |
| `react-dom` | 19.3.1 | MIT |
| `readable-stream` | 2.3.8 | MIT |
| `safe-buffer` | 5.1.2 | MIT |
| `scheduler` | 0.28.0 | MIT |
| `semver` | 7.8.5 | ISC |
| `server-only` | 0.0.1 | MIT |
| `setimmediate` | 1.0.5 | MIT |
| `sharp` | 0.35.5 | Apache-2.0 |
| `source-map-js` | 1.2.2 | BSD-3-Clause |
| `sprintf-js` | 1.0.3 | BSD-3-Clause |
| `string_decoder` | 1.1.1 | MIT |
| `strtok3` | 10.7.0 | MIT |
| `styled-jsx` | 5.1.6 | MIT |
| `@swc/helpers` | 0.5.23 | Apache-2.0 |
| `tailwindcss` | 4.3.3 | MIT |
| `@tailwindcss/node` | 4.3.3 | MIT |
| `@tailwindcss/oxide` | 4.3.3 | MIT |
| `@tailwindcss/oxide-linux-x64-gnu` | 4.3.3 | MIT |
| `@tailwindcss/oxide-linux-x64-musl` | 4.3.3 | MIT |
| `@tailwindcss/postcss` | 4.3.3 | MIT |
| `tapable` | 2.3.3 | MIT |
| `token-types` | 6.2.0 | MIT |
| `@tokenizer/inflate` | 0.6.0 | MIT |
| `@tokenizer/token` | 0.3.0 | MIT |
| `tslib` | 2.8.1 | 0BSD |
| `uint8array-extras` | 1.6.0 | MIT |
| `underscore` | 1.13.8 | MIT |
| `util-deprecate` | 1.0.2 | MIT |
| `xmlbuilder` | 10.1.1 | MIT |
| `@xmldom/xmldom` | 0.8.15 | MIT |
| `zod` | 4.6.7 | MIT |
