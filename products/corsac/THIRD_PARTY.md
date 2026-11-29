# Third-party material in Corsac Sign

Corsac's own code is Apache-2.0 (LICENSE). What it ships from others keeps its own licence, listed here.

## Packages

Corsac's production image installs 151 npm packages (`package-lock.json`, without development tools):
101 MIT, 18 Apache-2.0, 4 BSD-3-Clause, 3 ISC, 2 0BSD, 1 MIT-0, and these:

| Package | Licence | How Corsac uses it |
|---|---|---|
| `@img/sharp-libvips-*` 1.3.4 (with `@img/sharp-*`, Apache-2.0 AND LGPL-3.0-or-later) | LGPL-3.0-or-later | Next.js's optional image library. libvips is a separate, unmodified shared library, loaded only on the platform it was built for. Its source: https://github.com/lovell/sharp-libvips |
| `pako` 1.0.11 and 2.2.0 | MIT AND Zlib | Compression inside the PDF libraries. |
| `caniuse-lite` | CC-BY-4.0 | Browser support data read by Next.js at build time. Data by caniuse.com. |
| `postgres` 3.4.9 | Unlicense | The database driver. |
| `sax` 1.6.1 | BlueOak-1.0.0 | XML parsing inside the font and PDF libraries. |
| `png-js` 1.1.0 | MIT | PNG decoding inside the PDF libraries. Its npm package names no licence; its source (foliojs/png.js) is MIT. |

The direct dependencies are `@cantoo/pdf-lib`, `@signpdf/*`, `pdfjs-dist`, `pdfmake`, `fontkit`, `pkijs`, `asn1js`,
`@peculiar/x509`, `drizzle-orm`, `next`, `react`, `react-dom`, `jose`, `nodemailer`, `zod`,
`@asteasolutions/zod-to-openapi`, `@node-rs/argon2`, `reflect-metadata` and `postgres`: MIT, MIT-0 (`nodemailer`),
Apache-2.0 or BSD-3-Clause, except `postgres` above.

## Fonts

Each is under the SIL Open Font License 1.1, with its `OFL.txt` beside it in `assets/fonts/`:

- Inter (Regular, SemiBold): the certificate of completion. Copyright 2016 The Inter Project Authors.
- Caveat, Dancing Script and Great Vibes: the typed signature styles. Copyright 2014 The Caveat Project Authors;
  2016 The Dancing Script Project Authors; 2010 The Great Vibes Pro Project Authors.

The screens use Sora and Source Sans 3 from `packages/brand`, also OFL 1.1 with their licence beside them.

## Logos

- Corsac's own marks (`public/brand/`, `app/icon.svg`) are Codefox's trademarks, not covered by Apache-2.0
  (see TRADEMARKS.md at the root of the repository).
- The sign-in page shows the Google and Microsoft marks from `packages/brand/react/icons`, only on the button that
  signs in with that provider. They belong to Google LLC and Microsoft Corporation.
