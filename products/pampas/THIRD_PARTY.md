# Third-party material in Pampas

Pampas' own code is Apache-2.0 ([LICENSE](LICENSE)), and so are its two embed packages (`packages/core`,
`packages/react`). What it ships from others keeps its own licence, listed here.
[THIRD_PARTY_REVIEW.md](../../THIRD_PARTY_REVIEW.md) at the root of the repository covers the whole suite.

## Licences that ask more than credit

- **libvips** (`@img/sharp-libvips-*`), the image library behind Next.js's `sharp`, is LGPL-3.0-or-later. It is an
  unmodified shared library, loaded at run time; its source is at https://github.com/libvips/libvips.
- **jszip** is MIT or GPL-3.0-or-later; Pampas uses it under MIT.
- **caniuse-lite** is CC-BY-4.0, browser data from https://caniuse.com.

## Fonts

Each is under the SIL Open Font License 1.1, with its licence beside it in `app/fonts/`:

- Sora, Source Sans 3 and Fragment Mono: the screens and the forms' default theme.
- Caveat, Dancing Script and Great Vibes (`app/fonts/script/`): the typed signature styles.

A form's theme can also use a Google Font that a builder picks: Pampas fetches it from Google Fonts at that moment
(`lib/fonts/service.ts`), under that font's own licence. None is shipped.

## Logos

The sign-in page shows the Google and Microsoft marks (`packages/brand/react/icons.tsx`), only on the button that
signs in with that provider. They belong to Google LLC and Microsoft Corporation. Pampas' own marks (`public/brand/`,
`app/icon.svg`) are Codefox's trademarks, not covered by Apache-2.0 (TRADEMARKS.md at the root of the repository).

## Packages

Every package Pampas' server runs with in production, with the licence its own `package.json` declares (from
`npm query .prod` on the installed tree, 121 packages on 18 Nov 2026). Packages used only to build and test
Pampas are not listed.

| Package | Version | Licence |
|---|---|---|
| `ansi-regex` | 5.0.1 | MIT |
| `ansi-styles` | 4.3.0 | MIT |
| `argparse` | 1.0.10 | MIT |
| `@asteasolutions/zod-to-openapi` | 7.3.4 | MIT |
| `base64-js` | 1.5.1 | MIT |
| `baseline-browser-mapping` | 2.11.15 | Apache-2.0 |
| `@borewit/text-codec` | 0.2.3 | MIT |
| `buffer-crc32` | 1.0.0 | MIT |
| `camelcase` | 5.3.1 | MIT |
| `caniuse-lite` | 1.0.30001809 | CC-BY-4.0 |
| `client-only` | 0.0.1 | MIT |
| `cliui` | 6.0.0 | ISC |
| `clsx` | 2.1.1 | MIT |
| `color-convert` | 2.0.1 | MIT |
| `color-name` | 1.1.4 | MIT |
| `core-util-is` | 1.0.3 | MIT |
| `csstype` | 3.2.3 | MIT |
| `debug` | 4.4.3 | MIT |
| `decamelize` | 1.2.0 | MIT |
| `detect-libc` | 2.1.2 | Apache-2.0 |
| `dijkstrajs` | 1.0.3 | MIT |
| `dingbat-to-unicode` | 1.0.1 | BSD-2-Clause |
| `disposable-email-domains` | 1.0.62 | MIT |
| `@dnd-kit/accessibility` | 3.1.1 | MIT |
| `@dnd-kit/core` | 6.3.1 | MIT |
| `@dnd-kit/sortable` | 10.0.0 | MIT |
| `@dnd-kit/utilities` | 3.2.2 | MIT |
| `drizzle-orm` | 0.45.4 | Apache-2.0 |
| `duck` | 0.1.12 | BSD |
| `emoji-regex` | 8.0.0 | MIT |
| `entities` | 9.0.0 | BSD-2-Clause |
| `file-type` | 22.3.0 | MIT |
| `find-up` | 4.1.0 | MIT |
| `get-caller-file` | 2.0.5 | ISC |
| `ieee754` | 1.2.1 | BSD-3-Clause |
| `@img/colour` | 1.1.0 | MIT |
| `@img/sharp-libvips-linux-x64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-libvips-linuxmusl-x64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-linux-x64` | 0.35.5 | Apache-2.0 |
| `@img/sharp-linuxmusl-x64` | 0.35.5 | Apache-2.0 |
| `immediate` | 3.0.6 | MIT |
| `inherits` | 2.0.4 | ISC |
| `is-fullwidth-code-point` | 3.0.0 | MIT |
| `isarray` | 1.0.0 | MIT |
| `jose` | 6.2.17 | MIT |
| `jszip` | 3.10.2 | (MIT OR GPL-3.0-or-later) |
| `libphonenumber-js` | 1.13.12 | MIT |
| `lie` | 3.3.0 | MIT |
| `locate-path` | 5.0.0 | MIT |
| `lop` | 0.4.2 | BSD-2-Clause |
| `lucide-react` | 1.74.0 | ISC |
| `mammoth` | 1.13.0 | BSD-2-Clause |
| `ms` | 2.1.3 | MIT |
| `nanoid` | 3.3.18 | MIT |
| `nanoid` | 3.3.20 | MIT |
| `next` | 16.4.5 | MIT |
| `@next/env` | 16.4.5 | MIT |
| `@next/swc-linux-x64-gnu` | 16.4.5 | MIT |
| `@next/swc-linux-x64-musl` | 16.4.5 | MIT |
| `@node-rs/argon2` | 2.2.2 | MIT |
| `@node-rs/argon2-linux-x64-gnu` | 2.2.2 | MIT |
| `@node-rs/argon2-linux-x64-musl` | 2.2.2 | MIT |
| `nodemailer` | 10.6.0 | MIT-0 |
| `openapi3-ts` | 4.6.1 | MIT |
| `opentype.js` | 2.0.0 | MIT |
| `option` | 0.2.4 | BSD-2-Clause |
| `p-limit` | 2.3.0 | MIT |
| `p-locate` | 4.1.0 | MIT |
| `p-try` | 2.2.0 | MIT |
| `pako` | 1.0.11 | (MIT AND Zlib) |
| `parse5` | 8.1.1 | MIT |
| `path-exists` | 4.0.0 | MIT |
| `picocolors` | 1.1.1 | ISC |
| `playwright` | 1.64.1 | Apache-2.0 |
| `playwright-core` | 1.64.1 | Apache-2.0 |
| `@playwright/test` | 1.64.1 | Apache-2.0 |
| `pngjs` | 5.0.0 | MIT |
| `postcss` | 8.5.23 | MIT |
| `postcss` | 8.5.33 | MIT |
| `postgres` | 3.4.9 | Unlicense |
| `process-nextick-args` | 2.0.1 | MIT |
| `qrcode` | 1.5.4 | MIT |
| `react` | 19.3.1 | MIT |
| `react-dom` | 19.3.1 | MIT |
| `readable-stream` | 2.3.8 | MIT |
| `require-directory` | 2.1.1 | MIT |
| `require-main-filename` | 2.0.0 | ISC |
| `safe-buffer` | 5.1.2 | MIT |
| `scheduler` | 0.28.0 | MIT |
| `semver` | 7.8.5 | ISC |
| `set-blocking` | 2.0.0 | ISC |
| `setimmediate` | 1.0.5 | MIT |
| `sharp` | 0.35.5 | Apache-2.0 |
| `source-map-js` | 1.2.2 | BSD-3-Clause |
| `sprintf-js` | 1.0.3 | BSD-3-Clause |
| `string-width` | 4.2.3 | MIT |
| `string_decoder` | 1.1.1 | MIT |
| `strip-ansi` | 6.0.1 | MIT |
| `strtok3` | 10.8.0 | MIT |
| `styled-jsx` | 5.1.6 | MIT |
| `@swc/helpers` | 0.5.23 | Apache-2.0 |
| `tailwind-merge` | 3.7.0 | MIT |
| `token-types` | 6.2.0 | MIT |
| `@tokenizer/inflate` | 0.6.1 | MIT |
| `@tokenizer/token` | 0.3.0 | MIT |
| `tslib` | 2.8.1 | 0BSD |
| `@types/react` | 19.3.0 | MIT |
| `uint8array-extras` | 1.6.0 | MIT |
| `underscore` | 1.13.8 | MIT |
| `unpdf` | 1.9.1 | MIT |
| `util-deprecate` | 1.0.2 | MIT |
| `which-module` | 2.0.1 | ISC |
| `wrap-ansi` | 6.2.0 | MIT |
| `xmlbuilder` | 10.1.1 | MIT |
| `@xmldom/xmldom` | 0.8.15 | MIT |
| `y18n` | 4.0.3 | ISC |
| `yaml` | 2.9.0 | ISC |
| `yargs` | 15.4.1 | MIT |
| `yargs-parser` | 18.1.3 | ISC |
| `yazl` | 3.3.1 | MIT |
| `zod` | 4.6.7 | MIT |
