# Third-party material in Arctic

Arctic's own code is Apache-2.0 ([LICENSE](LICENSE)), and so are its notetaker (`bot-service/`) and its
transcription service (`stt/`). What they ship from others keeps its own licence, listed here.
[THIRD_PARTY_REVIEW.md](../../THIRD_PARTY_REVIEW.md) at the root of the repository covers the whole suite.

## Licences that ask more than credit

- **Google Chrome.** On amd64 the notetaker's image installs `google-chrome-stable` from Google's own apt repository
  (`bot-service/Dockerfile`), because Debian's Chromium loses the notetaker's Google sign-in when the sign-in
  window closes. Chrome is not open source: it is under the Google Chrome Terms of Service. On arm64 the image installs
  Debian's Chromium instead.
- **libvips** (`@img/sharp-libvips-*`), the image library behind Next.js's `sharp`, is LGPL-3.0-or-later. It is an
  unmodified shared library, loaded at run time; its source is at https://github.com/libvips/libvips.
- **ical.js** is MPL-2.0, used unmodified to read iCal calendar links; its source is at
  https://github.com/kewisch/ical.js.
- **caniuse-lite** is CC-BY-4.0, browser data from https://caniuse.com.

## Speech models

The transcription service downloads its model weights when its image is built. [`stt/NOTICE`](stt/NOTICE) names
them with their exact revisions:

- Parakeet TDT 0.6B v3 by NVIDIA, CC-BY-4.0 (ONNX export by istupakov).
- Silero VAD by the Silero Team, MIT (ONNX export by istupakov).
- Nemotron 3.5 ASR Streaming 0.6B by NVIDIA, OpenMDW-1.1 (ONNX export for sherpa-onnx). Not in the image: downloaded,
  pinned by revision and sha256, the first time a server with Arabic transcripts on transcribes in Arabic
  (`stt/arabic.py`).

Secret meetings transcribe in the browser, with no server involved:

- **@huggingface/transformers** 4.3.2, Apache-2.0, runs the model in a Web Worker.
- **onnxruntime-web** (the version transformers.js 4.3.2 depends on), MIT. Its WebAssembly runtime is copied into
  `public/secret/ort/` at build time (`scripts/copy-ort.mjs`) and served from Arctic's own origin.
- **Moonshine base** by UsefulSensors, MIT (ONNX export `onnx-community/moonshine-base-ONNX`, pinned to revision
  `b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad`). The weights are downloaded by the person's browser from
  huggingface.co the first time, and cached by the browser.

Its Python packages are pinned in [`stt/requirements.txt`](stt/requirements.txt): `onnx-asr` (MIT), `onnxruntime`
(MIT), `numpy` (BSD-3-Clause), `soundfile` (BSD-3-Clause, which reads audio through libsndfile, LGPL-2.1-or-later,
carried in its wheel as a shared library), `fastapi` (MIT), `uvicorn` (BSD-3-Clause), `python-multipart`
(Apache-2.0) and `sherpa-onnx` (Apache-2.0, which runs the Arabic model), with what pip installs beside them.

## Software in the images

Installed from Debian as separate programs, each under its own licence, with its copyright file in the image:

- the app: ffmpeg, to make and check the short branded clip the notetaker can show, and to read the recordings people
  import;
- the notetaker: PulseAudio, ffmpeg, Xvfb, x11vnc, noVNC (its copyright file kept at
  `/usr/local/share/licenses/novnc`), websockify, and the fonts the call tile and the recording use for any script
  (Liberation, Noto Color Emoji, Unifont, IPAfont Gothic, WenQuanYi Zen Hei, TLWG Loma, FreeFont and the X scalable
  fonts).

## Fonts

Sora, Source Sans 3 and Fragment Mono, under the SIL Open Font License 1.1: in the app as the `@fontsource`
packages listed below, and in the notetaker's call tile as files beside their licence
(`bot-service/assets/tile/fonts/`).

## Logos

The sign-in page shows the Google and Microsoft marks (`packages/brand/react/icons.tsx`), only on the button that
signs in with that provider. They belong to Google LLC and Microsoft Corporation. Arctic's own marks (`public/brand/`,
`public/favicon.png`, the call tile's wordmark) are Codefox's trademarks, not covered by Apache-2.0 (TRADEMARKS.md at
the root of the repository).

## Packages

Every package each part runs with in production, with the licence its own `package.json` declares, on 18 Nov 2026, less better-sqlite3 and the packages only it needed (removed 21 Dec 2026).
Packages used only to build and test Arctic are not listed.

### The app (from `pnpm licenses list --prod`, 49 packages)

| Package | Version | Licence |
|---|---|---|
| `@auth/core` | 0.41.3 | ISC |
| `baseline-browser-mapping` | 2.11.35 | Apache-2.0 |
| `caniuse-lite` | 1.0.30001819 | CC-BY-4.0 |
| `client-only` | 0.0.1 | MIT |
| `clsx` | 2.1.1 | MIT |
| `csstype` | 3.2.3 | MIT |
| `detect-libc` | 2.1.2 | Apache-2.0 |
| `@fontsource-variable/sora` | 5.3.0 | OFL-1.1 |
| `@fontsource-variable/source-sans-3` | 5.3.1 | OFL-1.1 |
| `@fontsource/fragment-mono` | 5.3.0 | OFL-1.1 |
| `ical.js` | 2.2.1 | MPL-2.0 |
| `@img/colour` | 1.1.0 | MIT |
| `@img/sharp-libvips-linux-x64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-libvips-linuxmusl-x64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-linux-x64` | 0.35.5 | Apache-2.0 |
| `@img/sharp-linuxmusl-x64` | 0.35.5 | Apache-2.0 |
| `jose` | 6.2.15 | MIT |
| `lucide-react` | 1.69.0 | ISC |
| `nanoid` | 3.3.18 | MIT |
| `next` | 16.5.3 | MIT |
| `next-auth` | 5.0.0-beta.32 | ISC |
| `@next/env` | 16.5.3 | MIT |
| `@next/swc-linux-x64-gnu` | 16.5.3 | MIT |
| `@next/swc-linux-x64-musl` | 16.5.3 | MIT |
| `@node-rs/argon2` | 2.2.2 | MIT |
| `@node-rs/argon2-linux-x64-gnu` | 2.2.2 | MIT |
| `@node-rs/argon2-linux-x64-musl` | 2.2.2 | MIT |
| `oauth4webapi` | 3.8.8 | MIT |
| `@panva/hkdf` | 1.2.1 | MIT |
| `picocolors` | 1.1.1 | ISC |
| `postcss` | 8.5.23 | MIT |
| `postgres` | 3.4.9 | Unlicense |
| `preact` | 10.24.3 | MIT |
| `preact-render-to-string` | 6.5.11 | MIT |
| `react` | 19.3.1 | MIT |
| `react-dom` | 19.3.1 | MIT |
| `scheduler` | 0.28.0 | MIT |
| `semver` | 7.8.5 | ISC |
| `semver` | 7.8.5 | ISC |
| `sharp` | 0.35.5 | Apache-2.0 |
| `source-map-js` | 1.2.2 | BSD-3-Clause |
| `styled-jsx` | 5.1.6 | MIT |
| `@swc/helpers` | 0.5.24 | Apache-2.0 |
| `tailwind-merge` | 3.7.0 | MIT |
| `tslib` | 2.8.1 | 0BSD |
| `@types/node` | 26.6.12 | MIT |
| `@types/react` | 19.3.0 | MIT |
| `undici-types` | 8.9.0 | MIT |
| `zod` | 4.6.7 | MIT |

### The notetaker (`bot-service`, from its `pnpm-lock.yaml`, 56 packages)

| Package | Version | Licence |
|---|---|---|
| `abstract-logging` | 2.0.1 | MIT |
| `ajv` | 8.20.0 | MIT |
| `ajv-formats` | 3.0.1 | MIT |
| `atomic-sleep` | 1.0.0 | MIT |
| `avvio` | 9.2.0 | MIT |
| `cookie` | 1.1.1 | MIT |
| `dequal` | 2.0.3 | MIT |
| `esbuild` | 0.28.2 | MIT |
| `@esbuild/linux-x64` | 0.28.2 | MIT |
| `fast-decode-uri-component` | 1.0.1 | MIT |
| `fast-deep-equal` | 3.1.3 | MIT |
| `fast-json-stringify` | 6.4.0 | MIT |
| `fast-json-stringify` | 7.2.0 | MIT |
| `fast-querystring` | 1.1.2 | MIT |
| `fast-uri` | 3.1.9 | BSD-3-Clause |
| `fast-uri` | 4.2.3 | BSD-3-Clause |
| `fastify` | 5.12.7 | MIT |
| `@fastify/ajv-compiler` | 4.0.5 | MIT |
| `@fastify/error` | 4.2.0 | MIT |
| `@fastify/fast-json-stringify-compiler` | 5.0.3 | MIT |
| `@fastify/forwarded` | 3.0.1 | MIT |
| `@fastify/merge-json-schemas` | 0.2.1 | MIT |
| `@fastify/proxy-addr` | 5.1.0 | MIT |
| `fastq` | 1.20.1 | ISC |
| `find-my-way` | 9.10.0 | MIT |
| `ipaddr.js` | 2.4.0 | MIT |
| `json-schema-ref-resolver` | 3.0.0 | MIT |
| `json-schema-traverse` | 1.0.0 | MIT |
| `light-my-request` | 6.6.0 | BSD-3-Clause |
| `on-exit-leak-free` | 2.1.2 | MIT |
| `pino` | 10.3.1 | MIT |
| `pino-abstract-transport` | 3.0.0 | MIT |
| `pino-std-serializers` | 7.1.0 | MIT |
| `@pinojs/redact` | 0.4.0 | MIT |
| `playwright` | 1.56.1 | Apache-2.0 |
| `playwright-core` | 1.56.1 | Apache-2.0 |
| `process-warning` | 4.0.1 | MIT |
| `process-warning` | 5.1.1 | MIT |
| `quick-format-unescaped` | 4.0.4 | MIT |
| `real-require` | 0.2.0 | MIT |
| `real-require` | 1.0.0 | MIT |
| `require-from-string` | 2.0.2 | MIT |
| `ret` | 0.5.0 | MIT |
| `reusify` | 1.1.0 | MIT |
| `rfdc` | 1.4.1 | MIT |
| `safe-regex2` | 5.1.1 | MIT |
| `safe-stable-stringify` | 2.5.0 | MIT |
| `secure-json-parse` | 4.1.0 | BSD-3-Clause |
| `semver` | 7.8.5 | ISC |
| `set-cookie-parser` | 2.7.2 | MIT |
| `sonic-boom` | 4.2.1 | MIT |
| `split2` | 4.2.0 | ISC |
| `thread-stream` | 4.2.0 | MIT |
| `toad-cache` | 3.7.1 | MIT |
| `tsx` | 4.23.15 | MIT |
| `ws` | 8.21.1 | MIT |
