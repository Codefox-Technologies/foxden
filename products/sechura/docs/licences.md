# Third-party licences

## Import and export (C8)

Each licence below was read from the LICENSE file in the installed package on
30 Sep 2026, not from the registry's `license` field. All of them are
permissive, so they are compatible with an Apache-2.0 product.

| Package | Version | LICENSE file | Used for |
|---|---|---|---|
| `csv-parse` | ^7.0.3 | The MIT License (Adaltas) | reading uploaded CSV |
| `read-excel-file` | ^9.3.10 | MIT License (catamphetamine) | reading the first sheet of an uploaded .xlsx |
| `write-excel-file` | ^4.1.1 | MIT License (catamphetamine) | writing .xlsx exports as typed cells, never formulas |
| `fflate` | ^0.8.3 | MIT License (Arjun Barrett) | summing an .xlsx's declared unpacked size before it is parsed |

`read-excel-file` also pulls in three packages:

- `saxen`: its LICENSE file says MIT.
- `unzipper-esm`: its LICENSE file is MIT text.
- `worker-f` (0.1.20): it ships **no LICENSE file**. Its package.json says
  `"license": "MIT"`. It has the same author as read-excel-file.

**Not chosen:**

- **exceljs** (MIT). Its last release was 4.4.0, and it pulls in `archiver`,
  `unzipper` 0.10 and `tmp`. That dependency tree is unmaintained, which is
  the wrong base for a parser that reads untrusted uploads.
- **SheetJS `xlsx`**. The npm package is frozen at 0.18.5, which has
  published advisories. Current releases are only distributed from the
  vendor's own CDN, outside the npm registry.

## Calendar, timeline and chart views (C11, lane V1)

Read on 30 Sep 2026 from the installed packages. Both engines are MIT, so
they are compatible with an Apache-2.0 product.

| Package | Version | LICENSE file | Used for |
|---|---|---|---|
| `@event-calendar/core` | 5.15.0 | **none shipped**; package.json says `"MIT"`; upstream's LICENSE (vkurko/calendar) is MIT, text below | the calendar view (month, week and list) |
| `svelte` | 5.57.1 (its runtime dependency) | MIT (Svelte Contributors) | EventCalendar's runtime |
| `dhtmlx-gantt` | 10.0.3 | The MIT License (MIT), XB Software | the timeline / Gantt view |

- **dhtmlx-gantt is pinned at 10 or later.** 8.x and 9.x were GPL-2.0-only,
  which is not compatible with Apache-2.0; 10.0.0 re-licensed the
  Community Edition as MIT. The PRO features (auto-scheduling, critical
  path, resources) are not in this package and are not used.
- **svelte's own dependencies** are MIT or Apache-2.0 by their LICENSE files
  (aria-query and axobject-query are Apache-2.0), except `is-reference` and
  `locate-character`, which ship no LICENSE file and say `"MIT"` in
  package.json. Those, like acorn and magic-string, are Svelte's compiler
  side; the calendar bundle only imports `svelte`'s client runtime.
- **The chart view uses no library**: plain SVG in `components/views/chart/ChartView.tsx`.

### EventCalendar's licence text

`@event-calendar/core` is distributed under the MIT licence but its npm
package ships no LICENSE file, so the text is carried here, as its terms
require ("included in all copies or substantial portions of the Software"):

```
MIT License

Copyright (c) 2021 vkurko

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Fonts

The den canon's font law: every face a den product ships is OFL or as freely
redistributable, so going public never means changing a typeface. Checked on
22 Oct 2026 from each file's own name table (copyright and licence records).

**In the app** (the brand's own files in `packages/brand/scripts/fonts/`, loaded by
`app/layout.tsx` with `next/font/local`):

| Face | Copyright (as embedded) | Licence |
|---|---|---|
| Sora (variable) | 2019 The Sora Project Authors | SIL OFL 1.1 |
| Source Sans 3 (variable) | 2023 Adobe, Reserved Font Name "Source" | SIL OFL 1.1 |
| Fragment Mono | 2022 The Fragment-Mono Project Authors | SIL OFL 1.1 |

The `OFL-*.txt` files beside the masters carry the licence and each face's notice,
as the OFL asks of every copy. The files are unmodified, so the Reserved Font Name "Source"
does not restrict them.

**In the lockups.** `public/brand/sechura-lockup-on-*.svg` and
`components/brand/lockup-geometry.ts` hold SECHURA and WORK as outlines cut
from Montserrat (2011 The Montserrat Project Authors) and Fragment Mono, both
OFL 1.1, by `scripts/brand/identity.py`. They are artwork drawn with the
fonts, not font software; no font file ships for them.

The shared renderer image includes Sora, Source Sans 3 and Fragment Mono,
plus the Debian DejaVu and Liberation fallback fonts. Its build is defined
in `renderer/Dockerfile`.
