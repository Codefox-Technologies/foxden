# Third-party material in Foxden

Foxden's own code is Apache-2.0 ([LICENSE-SCOPE.md](LICENSE-SCOPE.md)). This page lists what the suite ships from
others, under their own licences. An app's `THIRD_PARTY.md` or `NOTICE`, where it has one, gives that app's full
list. Each product's `pnpm-lock.yaml` (codefox.ai: `package-lock.json`; the CLI: `bun.lock`) is the exact inventory.

## Packages

Almost every package the apps install is under MIT, Apache-2.0, ISC, BSD-2-Clause, BSD-3-Clause, 0BSD or MIT-0.
The others, and what each app does with them:

| Package | Licence | Where, and how it is used |
|---|---|---|
| `@img/sharp-libvips-*` | LGPL-3.0-or-later | Every Next.js app (Fennec, Corsac, Pampas, Culpeo, Cape, Library, Admin): Next's optional image library. libvips is an unmodified shared library, loaded dynamically. Source: https://github.com/lovell/sharp-libvips |
| `caniuse-lite` | CC-BY-4.0 | Every Next.js app: browser support data read at build time, by caniuse.com. |
| `lightningcss` | MPL-2.0 | Admin: its CSS build. Unmodified. |
| `web-push` | MPL-2.0 | Fennec: browser push notifications. Unmodified. |
| `jszip` | MIT or GPL-3.0-or-later (dual) | Pampas, Library, Admin: used under MIT. |
| `postgres` | Unlicense | The database driver in most apps. |
| `pako` | MIT AND Zlib | Inside the PDF libraries. |
| `sax` | BlueOak-1.0.0 | Inside the font and PDF libraries. |

## Speech models (Arctic)

Arctic's transcription service (`products/arctic/stt`) ships model weights from others. Its `NOTICE` names them
with their exact revisions:

- Parakeet TDT 0.6B v3 by NVIDIA, CC-BY-4.0 (ONNX export by istupakov).
- Silero VAD by the Silero Team, MIT (ONNX export by istupakov).

## Fonts

Every font is under the SIL Open Font License 1.1, with its licence text beside it:

- Sora, Source Sans 3, Fragment Mono and Montserrat (`packages/brand/scripts/fonts/`, and the copies the apps and
  the documentation carry).
- Inter, Caveat, Dancing Script and Great Vibes (`products/corsac/assets/fonts/`), for Corsac's certificate and
  typed signatures.

## Other companies' logos

These marks belong to their owners. They are shown only to name the product they stand for, never as Foxden's.

- **Sign-in buttons:** Google and Microsoft (`packages/brand/react/icons`), on the button that signs in with that
  provider.
- **Admin's agent connections** (`products/admin/apps/auth/public/logos/clients/`): Anthropic, Claude, OpenAI,
  Gemini, DeepSeek, Cursor, Windsurf, Cline, VS Code, Antigravity, Hermes and OpenClaw, beside the instructions for
  connecting that client.

Foxden's own marks are listed in [TRADEMARKS.md](TRADEMARKS.md).

## Software in the images

- Arctic's images install Chromium, ffmpeg and PulseAudio from Debian as separate programs, under their own
  licences. The PDF renderer (`packages/renderer`) runs a pinned Chrome for Testing headless shell the same way.
- Cape's image is `node:26-alpine` with no extra system packages.
- The suite's Postgres image (`packages/postgres`) is the official `postgres:19-alpine` with pgvector 1.0.0 added,
  both under the PostgreSQL Licence.

## Code learned from, not copied

Arctic's Google Meet reader decodes a handful of protobuf field numbers first located by reading the Attendee
project (Elastic License 2.0). No Attendee code or identifier is used: the reader was written for Arctic, and every
number is pinned by Arctic's own captures. The rule
for any ELv2 or AGPL project is the same: wire facts and ideas only, never code.
