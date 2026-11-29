# Third-party material in Vulpes Library

Library's own code is Apache-2.0 ([LICENSE](LICENSE)). What it ships from others keeps its own licence, listed here.
[THIRD_PARTY_REVIEW.md](../../THIRD_PARTY_REVIEW.md) at the root of the repository covers the whole suite.

## Licences that ask more than credit

- **libvips** (`@img/sharp-libvips-*`), the image library behind Next.js's `sharp`, is LGPL-3.0-or-later. It is an
  unmodified shared library, loaded at run time; its source is at https://github.com/libvips/libvips.
- **jszip** is MIT or GPL-3.0-or-later; Library uses it under MIT.
- **caniuse-lite** is CC-BY-4.0, browser data from https://caniuse.com.

## Beside the app

- **The PDF printer** is the suite's renderer (`packages/renderer`), Codefox's own code under the licence in its
  folder. It runs as a separate service with headless Chromium, which keeps its own licences.
- **The database** is the suite's Postgres image (`packages/postgres`): the official `postgres:17-alpine` with
  pgvector added, both under the PostgreSQL Licence.
- **git** and **OpenSSH's client** come from Alpine into the app's image as separate programs (GPL-2.0 and the BSD
  licence), to mirror a git repository as a read-only space.

## Fonts

Sora, Source Sans 3 and Fragment Mono, from `packages/brand/scripts/fonts/`, each under the SIL Open Font License
1.1 with its licence beside it.

## Logos

The sign-in page shows the Google and Microsoft marks (`packages/brand/react/icons.tsx`), only on the button that
signs in with that provider. They belong to Google LLC and Microsoft Corporation. Library's own marks are Codefox's
trademarks, not covered by Apache-2.0 (TRADEMARKS.md at the root of the repository).

## Packages

Every package Library's server runs with in production, with the licence its own `package.json` declares (from
`npm query .prod` on the installed tree, 157 packages on 18 Nov 2026). Packages used only to build and test
Library are not listed.

| Package | Version | Licence |
|---|---|---|
| `argparse` | 1.0.10 | MIT |
| `argparse` | 2.0.1 | Python-2.0 |
| `base64-js` | 1.5.1 | MIT |
| `baseline-browser-mapping` | 2.11.34 | Apache-2.0 |
| `@borewit/text-codec` | 0.2.3 | MIT |
| `caniuse-lite` | 1.0.30001820 | CC-BY-4.0 |
| `client-only` | 0.0.1 | MIT |
| `core-util-is` | 1.0.3 | MIT |
| `csstype` | 3.2.3 | MIT |
| `d3-hierarchy` | 3.1.2 | ISC |
| `debug` | 4.4.3 | MIT |
| `detect-libc` | 2.1.2 | Apache-2.0 |
| `dingbat-to-unicode` | 1.0.2 | BSD-2-Clause |
| `drizzle-orm` | 0.45.4 | Apache-2.0 |
| `duck` | 0.1.12 | BSD |
| `entities` | 4.5.0 | BSD-2-Clause |
| `entities` | 8.1.0 | BSD-2-Clause |
| `esbuild` | 0.28.2 | MIT |
| `@esbuild/linux-x64` | 0.28.2 | MIT |
| `events` | 3.3.0 | MIT |
| `fast-equals` | 5.4.5 | MIT |
| `file-type` | 22.0.2 | MIT |
| `@floating-ui/core` | 1.8.0 | MIT |
| `@floating-ui/dom` | 1.8.0 | MIT |
| `@floating-ui/utils` | 0.2.12 | MIT |
| `graphology` | 0.26.0 | MIT |
| `graphology-types` | 0.24.8 | MIT |
| `graphology-utils` | 2.5.2 | MIT |
| `ieee754` | 1.2.1 | BSD-3-Clause |
| `@img/colour` | 1.1.0 | MIT |
| `@img/sharp-libvips-linux-x64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-libvips-linuxmusl-x64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-linux-x64` | 0.35.5 | Apache-2.0 |
| `@img/sharp-linuxmusl-x64` | 0.35.5 | Apache-2.0 |
| `immediate` | 3.0.6 | MIT |
| `inherits` | 2.0.4 | ISC |
| `isarray` | 1.0.0 | MIT |
| `isomorphic.js` | 0.2.5 | MIT |
| `jose` | 6.2.15 | MIT |
| `jszip` | 3.10.2 | (MIT OR GPL-3.0-or-later) |
| `lib0` | 0.2.119 | MIT |
| `lie` | 3.3.0 | MIT |
| `linkify-it` | 5.0.2 | MIT |
| `linkifyjs` | 4.4.0 | MIT |
| `lop` | 0.4.2 | BSD-2-Clause |
| `mammoth` | 1.13.0 | BSD-2-Clause |
| `markdown-it` | 14.3.3 | MIT |
| `mdurl` | 2.1.0 | MIT |
| `ms` | 2.1.3 | MIT |
| `nanoid` | 3.3.20 | MIT |
| `@napi-rs/canvas` | 1.0.13 | MIT |
| `@napi-rs/canvas-linux-x64-gnu` | 1.0.13 | MIT |
| `@napi-rs/canvas-linux-x64-musl` | 1.0.13 | MIT |
| `next` | 16.4.5 | MIT |
| `@next/env` | 16.4.5 | MIT |
| `@next/swc-linux-x64-gnu` | 16.4.5 | MIT |
| `@next/swc-linux-x64-musl` | 16.4.5 | MIT |
| `@node-rs/argon2` | 2.2.2 | MIT |
| `@node-rs/argon2-linux-x64-gnu` | 2.2.2 | MIT |
| `@node-rs/argon2-linux-x64-musl` | 2.2.2 | MIT |
| `nodemailer` | 10.3.1 | MIT-0 |
| `option` | 0.2.4 | BSD-2-Clause |
| `orderedmap` | 2.1.1 | MIT |
| `pako` | 1.0.11 | (MIT AND Zlib) |
| `parse5` | 8.0.1 | MIT |
| `pdf-lib` | 1.17.1 | MIT |
| `@pdf-lib/standard-fonts` | 1.0.0 | MIT |
| `@pdf-lib/upng` | 1.0.1 | MIT |
| `pdfjs-dist` | 6.3.289 | Apache-2.0 |
| `picocolors` | 1.1.1 | ISC |
| `playwright` | 1.64.1 | Apache-2.0 |
| `playwright-core` | 1.64.1 | Apache-2.0 |
| `@playwright/test` | 1.64.1 | Apache-2.0 |
| `postcss` | 8.5.23 | MIT |
| `postgres` | 3.4.9 | Unlicense |
| `process-nextick-args` | 2.0.1 | MIT |
| `prosemirror-changeset` | 2.4.5 | MIT |
| `prosemirror-commands` | 1.7.2 | MIT |
| `prosemirror-dropcursor` | 1.8.4 | MIT |
| `prosemirror-gapcursor` | 1.4.1 | MIT |
| `prosemirror-history` | 1.5.1 | MIT |
| `prosemirror-inputrules` | 1.5.1 | MIT |
| `prosemirror-keymap` | 1.2.3 | MIT |
| `prosemirror-model` | 1.25.12 | MIT |
| `prosemirror-schema-list` | 1.5.1 | MIT |
| `prosemirror-state` | 1.4.4 | MIT |
| `prosemirror-tables` | 1.8.5 | MIT |
| `prosemirror-transform` | 1.12.4 | MIT |
| `prosemirror-view` | 1.42.8 | MIT |
| `punycode.js` | 2.3.1 | MIT |
| `react` | 19.3.1 | MIT |
| `react-dom` | 19.3.1 | MIT |
| `readable-stream` | 2.3.8 | MIT |
| `rope-sequence` | 1.3.4 | MIT |
| `safe-buffer` | 5.1.2 | MIT |
| `scheduler` | 0.28.0 | MIT |
| `semver` | 7.8.5 | ISC |
| `setimmediate` | 1.0.5 | MIT |
| `sharp` | 0.35.5 | Apache-2.0 |
| `sigma` | 3.0.3 | MIT |
| `@sigma/edge-curve` | 3.1.0 | MIT |
| `@sigma/node-border` | 3.0.0 | MIT |
| `source-map-js` | 1.2.2 | BSD-3-Clause |
| `sprintf-js` | 1.0.3 | BSD-3-Clause |
| `string_decoder` | 1.1.1 | MIT |
| `strtok3` | 10.6.3 | MIT |
| `styled-jsx` | 5.1.6 | MIT |
| `@swc/helpers` | 0.5.23 | Apache-2.0 |
| `three` | 0.186.1 | MIT |
| `@tiptap/core` | 3.32.3 | MIT |
| `@tiptap/extension-blockquote` | 3.32.3 | MIT |
| `@tiptap/extension-bold` | 3.32.3 | MIT |
| `@tiptap/extension-bubble-menu` | 3.32.3 | MIT |
| `@tiptap/extension-code` | 3.32.3 | MIT |
| `@tiptap/extension-code-block` | 3.32.3 | MIT |
| `@tiptap/extension-collaboration` | 3.32.3 | MIT |
| `@tiptap/extension-collaboration-caret` | 3.32.3 | MIT |
| `@tiptap/extension-document` | 3.32.3 | MIT |
| `@tiptap/extension-floating-menu` | 3.32.3 | MIT |
| `@tiptap/extension-hard-break` | 3.32.3 | MIT |
| `@tiptap/extension-heading` | 3.32.3 | MIT |
| `@tiptap/extension-horizontal-rule` | 3.32.3 | MIT |
| `@tiptap/extension-image` | 3.32.3 | MIT |
| `@tiptap/extension-italic` | 3.32.3 | MIT |
| `@tiptap/extension-link` | 3.32.3 | MIT |
| `@tiptap/extension-list` | 3.32.3 | MIT |
| `@tiptap/extension-paragraph` | 3.32.3 | MIT |
| `@tiptap/extension-strike` | 3.32.3 | MIT |
| `@tiptap/extension-table` | 3.32.3 | MIT |
| `@tiptap/extension-text` | 3.32.3 | MIT |
| `@tiptap/extensions` | 3.32.3 | MIT |
| `@tiptap/pm` | 3.32.3 | MIT |
| `@tiptap/react` | 3.32.3 | MIT |
| `@tiptap/suggestion` | 3.32.3 | MIT |
| `@tiptap/y-tiptap` | 3.0.11 | MIT |
| `token-types` | 6.1.2 | MIT |
| `@tokenizer/inflate` | 0.4.1 | MIT |
| `@tokenizer/token` | 0.3.0 | MIT |
| `tslib` | 1.14.1 | 0BSD |
| `tslib` | 2.8.1 | 0BSD |
| `tsx` | 4.23.15 | MIT |
| `@types/react` | 19.3.0 | MIT |
| `@types/react-dom` | 19.3.0 | MIT |
| `@types/use-sync-external-store` | 0.0.6 | MIT |
| `uc.micro` | 2.1.0 | MIT |
| `uint8array-extras` | 1.6.0 | MIT |
| `underscore` | 1.13.8 | MIT |
| `unpdf` | 1.8.1 | MIT |
| `use-sync-external-store` | 1.7.0 | MIT |
| `util-deprecate` | 1.0.2 | MIT |
| `w3c-keyname` | 2.2.8 | MIT |
| `ws` | 8.22.0 | MIT |
| `xmlbuilder` | 10.1.1 | MIT |
| `@xmldom/xmldom` | 0.8.15 | MIT |
| `y-protocols` | 1.0.7 | MIT |
| `yjs` | 13.6.33 | MIT |
| `zod` | 4.6.7 | MIT |
