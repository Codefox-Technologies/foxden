/**
 * Lucide geometry: ISC License, Copyright (c) 2026 Lucide Icons and Contributors.
 * Feather-derived geometry: MIT License, Copyright (c) 2013-present Cole Bemis.
 * Source: lucide-react 1.25.0; github from lucide-react 0.545.0.
 *
 * ISC License
 *
 * Copyright (c) 2026 Lucide Icons and Contributors
 * Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2023 as part of
 * Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2025.
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
 * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
 * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
 * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 *
 *
 * The MIT License (MIT), for Feather-derived geometry
 *
 * Copyright (c) 2013-present Cole Bemis
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type { ReactNode } from "react";
import { cx } from "./cx";

/**
 * The kit's one icon set: inline SVG on
 * a 24 grid at lucide's designed weight (a 2 stroke, round caps and joins,
 * `currentColor`), so no product needs an icon dependency to use the kit.
 * Decorative by default (`aria-hidden`); an icon that is the only content of
 * a control takes its name from the control, never from here.
 *
 * The suite's core vocabulary (navigation, status, actions, the AI pair) is
 * drawn here to the den glyph spec rather than traced from lucide: forms sit
 * on a 20-unit live area (2 in from the frame, circles overshooting to 9.25
 * radii for optical balance), boxes carry generous corners, and small details
 * that must survive 16px are filled pips (`fill="currentColor"
 * stroke="none"`) rather than stroked dots. One idea per glyph; anything
 * finer than a 2.5-unit gap between strokes closes up at 16px and belongs to
 * a larger size, not to the glyph.
 *
 * Add an icon by appending a row to ICONS: its children, drawn on the grid.
 */
const ICONS = {
  "badge-check": <><path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" /><path d="m9 12 2 2 4-4" /></>,
  "calendar-heart": <><path d="M12.127 22H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5.125" /><path d="M14.62 18.8A2.25 2.25 0 1 1 18 15.836a2.25 2.25 0 1 1 3.38 2.966l-2.626 2.856a.998.998 0 0 1-1.507 0z" /><path d="M16 2v4" /><path d="M3 10h18" /><path d="M8 2v4" /></>,
  "clipboard-list": <><rect width="8" height="4" x="8" y="2" rx="1" ry="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><path d="M12 11h4" /><path d="M12 16h4" /><path d="M8 11h.01" /><path d="M8 16h.01" /></>,
  "file-plus-2": <><path d="M11.35 22H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v5.35" /><path d="M14 2v5a1 1 0 0 0 1 1h5" /><path d="M14 19h6" /><path d="M17 16v6" /></>,
  "file-x": <><path d="M13.9 3H7.2A2.7 2.7 0 0 0 4.5 5.7v12.6A2.7 2.7 0 0 0 7.2 21h9.6a2.7 2.7 0 0 0 2.7-2.7V8.6a1.6 1.6 0 0 0-.47-1.13l-4.2-4.2A1.6 1.6 0 0 0 13.9 3Z" /><path d="M14 3.2V6.8a1.5 1.5 0 0 0 1.5 1.5h3.6" /><path d="m9.6 11 4.8 4.8" /><path d="m14.4 11-4.8 4.8" /></>,
  "files": <><path d="M15 2h-4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8" /><path d="M16.706 2.706A2.4 2.4 0 0 0 15 2v5a1 1 0 0 0 1 1h5a2.4 2.4 0 0 0-.706-1.706z" /><path d="M5 7a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 1.732-1" /></>,
  "pencil-line": <><path d="M13 21h8" /><path d="m15 5 4 4" /><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" /></>,
  "search": <><circle cx="10.7" cy="10.7" r="6.8" /><path d="M15.7 15.7 20.4 20.4" /></>,
  "square-check": <><rect width="18" height="18" x="3" y="3" rx="2" /><path d="m9 12 2 2 4-4" /></>,
  "text-cursor-input": <><path d="M12 20h-1a2 2 0 0 1-2-2 2 2 0 0 1-2 2H6" /><path d="M13 8h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-7" /><path d="M5 16H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h1" /><path d="M6 4h1a2 2 0 0 1 2 2 2 2 0 0 1 2-2h1" /><path d="M9 6v12" /></>,
  "waypoints": <><path d="m10.586 5.414-5.172 5.172" /><path d="m18.586 13.414-5.172 5.172" /><path d="M6 12h12" /><circle cx="12" cy="20" r="2" /><circle cx="12" cy="4" r="2" /><circle cx="20" cy="12" r="2" /><circle cx="4" cy="12" r="2" /></>,
  "webhook": <><path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2" /><path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06" /><path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8" /></>,
  "x": <><path d="M6 6 18 18" /><path d="M18 6 6 18" /></>,
  "check": <path d="m5 12.5 4.5 4.5L19 7.5" />,
  "plus": <><path d="M12 5.4v13.2" /><path d="M5.4 12h13.2" /></>,
  "minus": <path d="M5.6 12h12.8" />,
  eye: (
    <>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  "eye-off": (
    <>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
      <path d="m3 3 18 18" />
    </>
  ),
  "chevron-right": <path d="m9.2 5.8 6.2 6.2-6.2 6.2" />,
  "chevron-left": <path d="m14.8 5.8-6.2 6.2 6.2 6.2" />,
  "chevron-down": <path d="m5.8 9.2 6.2 6.2 6.2-6.2" />,
  "chevron-up": <path d="m5.8 14.8 6.2-6.2 6.2 6.2" />,
  "arrow-right": <><path d="M 4.1 12 L 19.3 12" /><path d="M 19.3 12 l -4.39 -3.14" /><path d="M 19.3 12 l -4.39 3.14" /></>,
  "arrow-left": <><path d="M 19.9 12 L 4.7 12" /><path d="M 4.7 12 l 4.39 3.14" /><path d="M 4.7 12 l 4.39 -3.14" /></>,
  "arrow-up-right": <><path d="M 6.41 17.59 L 17.16 6.84" /><path d="M 17.16 6.84 l -5.33 0.89" /><path d="M 17.16 6.84 l -0.89 5.33" /></>,
  "alert": <><circle cx="12" cy="12" r="9.25" /><path d="M12 7.6v4.9" /><circle cx="12" cy="16.4" r="1.25" fill="currentColor" stroke="none" /></>,
  "clock": <><circle cx="12" cy="12" r="9.25" /><path d="M12 6.9V12l3.3 2.2" /></>,
  "info": <><circle cx="12" cy="12" r="9.25" /><path d="M12 11v5.2" /><circle cx="12" cy="7.7" r="1.25" fill="currentColor" stroke="none" /></>,
  "check-circle": <><circle cx="12" cy="12" r="9.25" /><path d="m8 12.4 2.7 2.7L16.3 9.4" /></>,
  "warning": <><path d="M10.7 4.1 2.9 17.6a1.9 1.9 0 0 0 1.6 2.9h15a1.9 1.9 0 0 0 1.6-2.9L13.3 4.1a1.55 1.55 0 0 0-2.6 0Z" /><path d="M12 9.7v4" /><circle cx="12" cy="16.9" r="1.25" fill="currentColor" stroke="none" /></>,
  "funnel": <path d="M3.8 6h16.4M6.6 12h10.8M9.6 18h4.8" />,
  "calendar": <><rect x="3.4" y="5" width="17.2" height="15.6" rx="2.6" /><path d="M3.4 10h17.2" /><path d="M8 3v4" /><path d="M16 3v4" /></>,
  "more": <><circle cx="5.6" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="18.4" cy="12" r="1.3" fill="currentColor" stroke="none" /></>,
  "copy": <><rect x="8.6" y="8.6" width="12" height="12" rx="2.4" /><path d="M15.4 8.6V6a2.4 2.4 0 0 0-2.4-2.4H6A2.4 2.4 0 0 0 3.6 6v7A2.4 2.4 0 0 0 6 15.4h2.6" /></>,
  "external": <><path d="M13.4 4.2h4.4v4.4" /><path d="M17.8 4.2 9.8 12.2" /><path d="M16.8 13.6v4.9a1.9 1.9 0 0 1-1.9 1.9H5.5a1.9 1.9 0 0 1-1.9-1.9V9.1a1.9 1.9 0 0 1 1.9-1.9h4.9" /></>,
  "user": <><circle cx="12" cy="8.1" r="4.1" /><path d="M4.6 20.8v-.9a5.6 5.6 0 0 1 5.6-5.6h3.6a5.6 5.6 0 0 1 5.6 5.6v.9" /></>,
  "users": <><circle cx="9.2" cy="8.4" r="3.7" /><path d="M2.9 20.4v-.8a4.9 4.9 0 0 1 4.9-4.9h2.8a4.9 4.9 0 0 1 4.9 4.9v.8" /><path d="M16.2 4.9a3.7 3.7 0 0 1 0 7" /><path d="M18 14.9a4.9 4.9 0 0 1 3.1 4.55v.95" /></>,
  "file": <><path d="M13.9 3H7.2A2.7 2.7 0 0 0 4.5 5.7v12.6A2.7 2.7 0 0 0 7.2 21h9.6a2.7 2.7 0 0 0 2.7-2.7V8.6a1.6 1.6 0 0 0-.47-1.13l-4.2-4.2A1.6 1.6 0 0 0 13.9 3Z" /><path d="M14 3.2V6.8a1.5 1.5 0 0 0 1.5 1.5h3.6" /></>,
  "download": <><path d="M12 3.4v11.4" /><path d="m7.4 10.2 4.6 4.6 4.6-4.6" /><path d="M4.4 17.4v1.4a2.2 2.2 0 0 0 2.2 2.2h10.8a2.2 2.2 0 0 0 2.2-2.2v-1.4" /></>,
  "lock": <><rect x="4.4" y="10.2" width="15.2" height="10.4" rx="2.6" /><path d="M8 10.2V7.4a4 4 0 0 1 8 0v2.8" /><circle cx="12" cy="14.6" r="1.2" fill="currentColor" stroke="none" /><path d="M12 15.8v1.8" /></>,
  "folder": <path d="M3.4 7.2a2.2 2.2 0 0 1 2.2-2.2h4.1a2 2 0 0 1 1.5.7l1.3 1.5h6a2.2 2.2 0 0 1 2.2 2.2v8.1a2.2 2.2 0 0 1-2.2 2.2H5.6a2.2 2.2 0 0 1-2.2-2.2Z" />,
  "grip": <><circle cx="6.2" cy="6" r="1.15" fill="currentColor" stroke="none" /><circle cx="12" cy="6" r="1.15" fill="currentColor" stroke="none" /><circle cx="17.8" cy="6" r="1.15" fill="currentColor" stroke="none" /><circle cx="6.2" cy="12" r="1.15" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.15" fill="currentColor" stroke="none" /><circle cx="17.8" cy="12" r="1.15" fill="currentColor" stroke="none" /><circle cx="6.2" cy="18" r="1.15" fill="currentColor" stroke="none" /><circle cx="12" cy="18" r="1.15" fill="currentColor" stroke="none" /><circle cx="17.8" cy="18" r="1.15" fill="currentColor" stroke="none" /></>,
  "image": <><rect x="3.2" y="3.2" width="17.6" height="17.6" rx="2.6" /><circle cx="8.4" cy="8.4" r="1.5" fill="currentColor" stroke="none" /><path d="m6.2 18.2 3.9-4.3 2.9 2.9 2.6-2.6 3.2 3.7" /></>,
  audio: <><path d="M9 18V5l12-2v13M9 9l12-2" /><ellipse cx="6" cy="18" rx="3" ry="3" /><ellipse cx="18" cy="16" rx="3" ry="3" /></>,
  "upload": <><path d="M12 14.8V3.4" /><path d="m7.4 8 4.6-4.6L16.6 8" /><path d="M4.4 17.4v1.4a2.2 2.2 0 0 0 2.2 2.2h10.8a2.2 2.2 0 0 0 2.2-2.2v-1.4" /></>,
  "play": <path d="M8.1 5.1 18.6 11.08a1.05 1.05 0 0 1 0 1.84L8.1 18.9a1.05 1.05 0 0 1-1.57-.92V6.02a1.05 1.05 0 0 1 1.57-.92Z" fill="currentColor" stroke="none" />,
  "pause": <><path d="M8.4 5v14" /><path d="M15.6 5v14" /></>,
  pencil: <><path d="m16 3 5 5-12 12-6 1 1-6ZM14 5l5 5" /></>,
  board: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16M15 4v16M6 8v4M12 8v7M18 8v3" /></>,
  table: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M9 10v10M15 10v10M3 15h18" /></>,
  cards: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
  "agent": <><path d="M4.69 7.5 4.5 3.56Q4.5 2.81 5.25 3.38L9.94 7.13L14.06 7.13L18.75 3.38Q19.5 2.81 19.5 3.56L19.31 7.5Z" fill="currentColor" stroke="none" /><rect x="3.2" y="7.3" width="17.6" height="13.1" rx="5.06" /><rect x="2.06" y="11.63" width="1.69" height="4.5" rx="0.84" fill="currentColor" stroke="none" /><rect x="20.25" y="11.63" width="1.69" height="4.5" rx="0.84" fill="currentColor" stroke="none" /><rect x="7.88" y="12" width="2.25" height="3.19" rx="1.13" fill="currentColor" stroke="none" /><rect x="13.88" y="12" width="2.25" height="3.19" rx="1.13" fill="currentColor" stroke="none" /><path d="M 21.3 2 C 21.62 4.09 21.81 4.28 23.9 4.6 C 23.58 6.69 23.39 6.88 21.3 7.2 C 20.98 5.11 20.79 4.92 18.7 4.6 C 19.02 2.51 19.21 2.32 21.3 2 Z" fill="currentColor" stroke="none" /></>,
  paperclip: <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />,
  send: <><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></>,

  // Product census, lab screens and core UI vocabulary. Append new glyphs here.
  "activity": <path d="M2.8 12.3h3.1a1 1 0 0 1 .96.72l1.9 6.5a.5.5 0 0 0 .96-.02l3.6-14.9a.5.5 0 0 1 .96-.01l1.9 8.42a1 1 0 0 0 .96.76h4.2" />,
  "alert-triangle": <><path d="M10.7 4.1 2.9 17.6a1.9 1.9 0 0 0 1.6 2.9h15a1.9 1.9 0 0 0 1.6-2.9L13.3 4.1a1.55 1.55 0 0 0-2.6 0Z" /><path d="M12 9.7v4" /><circle cx="12" cy="16.9" r="1.25" fill="currentColor" stroke="none" /></>,
  "app-window": <><rect x="2" y="4" width="20" height="16" rx="2" /><path d="M10 4v4" /><path d="M2 8h20" /><path d="M6 4v4" /></>,
  "archive": <><rect x="3" y="3.4" width="18" height="4.6" rx="1.4" /><path d="M5 8v10.2a2.4 2.4 0 0 0 2.4 2.4h9.2a2.4 2.4 0 0 0 2.4-2.4V8" /><path d="M10 12.2h4" /></>,
  "archive-restore": <><rect width="20" height="5" x="2" y="3" rx="1" /><path d="M4 8v11a2 2 0 0 0 2 2h2" /><path d="M20 8v11a2 2 0 0 1-2 2h-2" /><path d="m9 15 3-3 3 3" /><path d="M12 12v9" /></>,
  "arrow-down": <><path d="M 12 4.1 L 12 19.3" /><path d="M 12 19.3 l 3.14 -4.39" /><path d="M 12 19.3 l -3.14 -4.39" /></>,
  "arrow-down-left": <><path d="M 17.59 6.41 L 6.84 17.16" /><path d="M 6.84 17.16 l 5.33 -0.89" /><path d="M 6.84 17.16 l 0.89 -5.33" /></>,
  "arrow-down-right": <><path d="M 6.41 6.41 L 17.16 17.16" /><path d="M 17.16 17.16 l -0.89 -5.33" /><path d="M 17.16 17.16 l -5.33 -0.89" /></>,
  "arrow-down-wide-narrow": <><path d="m3 16 4 4 4-4" /><path d="M7 20V4" /><path d="M11 4h10" /><path d="M11 8h7" /><path d="M11 12h4" /></>,
  "arrow-right-circle": <><circle cx="12" cy="12" r="10" /><path d="m12 16 4-4-4-4" /><path d="M8 12h8" /></>,
  "arrow-right-left": <><path d="M4 9h13.5" /><path d="m14.2 5.7 3.6 3.3-3.6 3.3" /><path d="M20 15H6.5" /><path d="m9.8 11.7-3.6 3.3 3.6 3.3" /></>,
  "arrow-up": <><path d="M 12 19.9 L 12 4.7" /><path d="M 12 4.7 l -3.14 4.39" /><path d="M 12 4.7 l 3.14 4.39" /></>,
  "arrow-up-left": <><path d="M 17.59 17.59 L 6.84 6.84" /><path d="M 6.84 6.84 l 0.89 5.33" /><path d="M 6.84 6.84 l 5.33 0.89" /></>,
  "asterisk": <><path d="M12 4.5v15" /><path d="m5.4 8.3 13.2 7.4" /><path d="M18.6 8.3 5.4 15.7" /></>,
  "at-sign": <><circle cx="12" cy="12" r="4" /><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" /></>,
  "audio-lines": <><path d="M2 10v3" /><path d="M6 6v11" /><path d="M10 3v18" /><path d="M14 8v7" /><path d="M18 5v13" /><path d="M22 10v3" /></>,
  "badge": <path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" />,
  "ban": <><circle cx="12" cy="12" r="9.25" /><path d="M5.6 5.6 18.4 18.4" /></>,
  "bell": <><path d="M18 15.6V10.5a6 6 0 0 0-12 0v5.1l-1.6 2.5a.9.9 0 0 0 .75 1.4h13.7a.9.9 0 0 0 .75-1.4Z" /><path d="M10 20.4a2.2 2.2 0 0 0 4 0" /></>,
  "bell-off": <><path d="M10.268 21a2 2 0 0 0 3.464 0" /><path d="M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742" /><path d="m2 2 20 20" /><path d="M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05" /></>,
  "blocks": <><path d="M10 22V7a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 0 0-1-1H2" /><rect x="14" y="2" width="8" height="8" rx="1" /></>,
  "book-open": <><path d="M12 6.8C10.7 5.2 8.9 4.4 6.6 4.4a9.9 9.9 0 0 0-2.8.4 1 1 0 0 0-.7.96v11.4a1 1 0 0 0 1.18.98 8.6 8.6 0 0 1 2.12-.18c2.3.12 4.1.9 5.6 2.4" /><path d="M12 6.8c1.3-1.6 3.1-2.4 5.4-2.4a9.9 9.9 0 0 1 2.8.4 1 1 0 0 1 .7.96v11.4a1 1 0 0 1-1.18.98 8.6 8.6 0 0 0-2.12-.18c-2.3.12-4.1.9-5.6 2.4" /><path d="M12 6.8v13.16" /></>,
  "bookmark": <path d="M6.4 3.8h11.2a1.4 1.4 0 0 1 1.4 1.4v14.98a1 1 0 0 1-1.55.83L12 17.05l-5.45 3.96a1 1 0 0 1-1.55-.83V5.2a1.4 1.4 0 0 1 1.4-1.4Z" />,
  "bot": <><path d="M4.69 7.5 4.5 3.56Q4.5 2.81 5.25 3.38L9.94 7.13L14.06 7.13L18.75 3.38Q19.5 2.81 19.5 3.56L19.31 7.5Z" fill="currentColor" stroke="none" /><rect x="3.2" y="7.3" width="17.6" height="13.1" rx="5.06" /><rect x="2.06" y="11.63" width="1.69" height="4.5" rx="0.84" fill="currentColor" stroke="none" /><rect x="20.25" y="11.63" width="1.69" height="4.5" rx="0.84" fill="currentColor" stroke="none" /><rect x="7.88" y="12" width="2.25" height="3.19" rx="1.13" fill="currentColor" stroke="none" /><rect x="13.88" y="12" width="2.25" height="3.19" rx="1.13" fill="currentColor" stroke="none" /></>,
  "bot-off": <><path d="M13.67 8H18a2 2 0 0 1 2 2v4.33" /><path d="M2 14h2" /><path d="M20 14h2" /><path d="M22 22 2 2" /><path d="M8 8H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 1.414-.586" /><path d="M9 13v2" /><path d="M9.67 4H12v2.33" /></>,
  "briefcase": <><path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" /><rect width="20" height="14" x="2" y="6" rx="2" /></>,
  "brush": <><path d="m11 10 3 3" /><path d="M6.5 21A3.5 3.5 0 1 0 3 17.5a2.62 2.62 0 0 1-.708 1.792A1 1 0 0 0 3 21z" /><path d="M9.969 17.031 21.378 5.624a1 1 0 0 0-3.002-3.002L6.967 14.031" /></>,
  "bug": <><path d="M12 20v-9" /><path d="M14 7a4 4 0 0 1 4 4v3a6 6 0 0 1-12 0v-3a4 4 0 0 1 4-4z" /><path d="M14.12 3.88 16 2" /><path d="M21 21a4 4 0 0 0-3.81-4" /><path d="M21 5a4 4 0 0 1-3.55 3.97" /><path d="M22 13h-4" /><path d="M3 21a4 4 0 0 1 3.81-4" /><path d="M3 5a4 4 0 0 0 3.55 3.97" /><path d="M6 13H2" /><path d="m8 2 1.88 1.88" /><path d="M9 7.13V6a3 3 0 1 1 6 0v1.13" /></>,
  "building": <><path d="M10 12h4" /><path d="M10 8h4" /><path d="M14 21v-3a2 2 0 0 0-4 0v3" /><path d="M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2" /><path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16" /></>,
  "building-2": <><path d="M10 12h4" /><path d="M10 8h4" /><path d="M14 21v-3a2 2 0 0 0-4 0v3" /><path d="M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2" /><path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16" /></>,
  "cable": <><path d="M17 19a1 1 0 0 1-1-1v-2a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2a1 1 0 0 1-1 1z" /><path d="M17 21v-2" /><path d="M19 14V6.5a1 1 0 0 0-7 0v11a1 1 0 0 1-7 0V10" /><path d="M21 21v-2" /><path d="M3 5V3" /><path d="M4 10a2 2 0 0 1-2-2V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2a2 2 0 0 1-2 2z" /><path d="M7 5V3" /></>,
  "calculator": <><rect width="16" height="20" x="4" y="2" rx="2" /><line x1="8" x2="16" y1="6" y2="6" /><line x1="16" x2="16" y1="14" y2="18" /><path d="M16 10h.01" /><path d="M12 10h.01" /><path d="M8 10h.01" /><path d="M12 14h.01" /><path d="M8 14h.01" /><path d="M12 18h.01" /><path d="M8 18h.01" /></>,
  "calendar-check": <><rect x="3.4" y="5" width="17.2" height="15.6" rx="2.6" /><path d="M3.4 10h17.2" /><path d="M8 3v4" /><path d="M16 3v4" /><path d="m8.7 14.2 2.2 2.2 4.4-4.5" /></>,
  "calendar-clock": <><path d="M16 14v2.2l1.6 1" /><path d="M16 2v4" /><path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5" /><path d="M3 10h5" /><path d="M8 2v4" /><circle cx="16" cy="16" r="6" /></>,
  "calendar-days": <><rect x="3.4" y="5" width="17.2" height="15.6" rx="2.6" /><path d="M3.4 10h17.2" /><path d="M8 3v4" /><path d="M16 3v4" /><circle cx="8" cy="14" r="1.05" fill="currentColor" stroke="none" /><circle cx="12" cy="14" r="1.05" fill="currentColor" stroke="none" /><circle cx="16" cy="14" r="1.05" fill="currentColor" stroke="none" /><circle cx="8" cy="17.4" r="1.05" fill="currentColor" stroke="none" /><circle cx="12" cy="17.4" r="1.05" fill="currentColor" stroke="none" /><circle cx="16" cy="17.4" r="1.05" fill="currentColor" stroke="none" /></>,
  "calendar-off": <><path d="M4.2 4.2A2 2 0 0 0 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 1.82-1.18" /><path d="M21 15.5V6a2 2 0 0 0-2-2H9.5" /><path d="M16 2v4" /><path d="M3 10h7" /><path d="M21 10h-5.5" /><path d="m2 2 20 20" /></>,
  "calendar-plus": <><rect x="3.4" y="5" width="17.2" height="15.6" rx="2.6" /><path d="M3.4 10h17.2" /><path d="M8 3v4" /><path d="M16 3v4" /><path d="M12 13.4v4.4" /><path d="M9.8 15.6h4.4" /></>,
  "calendar-range": <><rect width="18" height="18" x="3" y="4" rx="2" /><path d="M16 2v4" /><path d="M3 10h18" /><path d="M8 2v4" /><path d="M17 14h-6" /><path d="M13 18H7" /><path d="M7 14h.01" /><path d="M17 18h.01" /></>,
  "calendar-x": <><rect x="3.4" y="5" width="17.2" height="15.6" rx="2.6" /><path d="M3.4 10h17.2" /><path d="M8 3v4" /><path d="M16 3v4" /><path d="m9.4 13.6 5.2 5.2" /><path d="m14.6 13.6-5.2 5.2" /></>,
  "chart-bar": <><path d="M4.2 3.6v14.8a2 2 0 0 0 2 2h13.6" /><path d="M8.6 16.6v-4.4" /><path d="M13 16.6V7" /><path d="M17.4 16.6v-6.6" /></>,
  "chart-column": <><path d="M4.2 3.6v14.8a2 2 0 0 0 2 2h13.6" /><path d="M8.6 16.6v-4.4" /><path d="M13 16.6V7" /><path d="M17.4 16.6v-6.6" /></>,
  "chart-line": <><path d="M4.2 3.6v14.8a2 2 0 0 0 2 2h13.6" /><path d="m7.6 14.8 3.8-4.2 3.2 2.9 4.4-5.3" /></>,
  "chart-no-axes-column": <><path d="M5 21v-6" /><path d="M12 21V3" /><path d="M19 21V9" /></>,
  "chart-pie": <><path d="M21 12c.552 0 1.005-.449.95-.998a10 10 0 0 0-8.953-8.951c-.55-.055-.998.398-.998.95v8a1 1 0 0 0 1 1z" /><path d="M21.21 15.89A10 10 0 1 1 8 2.83" /></>,
  "check-check": <><path d="M18 6 7 17l-5-5" /><path d="m22 10-7.5 7.5L13 16" /></>,
  "chevrons-down": <><path d="m7 6 5 5 5-5" /><path d="m7 13 5 5 5-5" /></>,
  "chevrons-left": <><path d="m11 17-5-5 5-5" /><path d="m18 17-5-5 5-5" /></>,
  "chevrons-right": <><path d="m6 17 5-5-5-5" /><path d="m13 17 5-5-5-5" /></>,
  "chevrons-up": <><path d="m17 11-5-5-5 5" /><path d="m17 18-5-5-5 5" /></>,
  "chevrons-up-down": <><path d="m7 15 5 5 5-5" /><path d="m7 9 5-5 5 5" /></>,
  "circle": <circle cx="12" cy="12" r="10" />,
  "circle-alert": <><circle cx="12" cy="12" r="10" /><line x1="12" x2="12" y1="8" y2="12" /><line x1="12" x2="12.01" y1="16" y2="16" /></>,
  "circle-arrow-right": <><circle cx="12" cy="12" r="10" /><path d="m12 16 4-4-4-4" /><path d="M8 12h8" /></>,
  "circle-check": <><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></>,
  "circle-dashed": <><path d="M10.1 2.182a10 10 0 0 1 3.8 0" /><path d="M13.9 21.818a10 10 0 0 1-3.8 0" /><path d="M17.609 3.721a10 10 0 0 1 2.69 2.7" /><path d="M2.182 13.9a10 10 0 0 1 0-3.8" /><path d="M20.279 17.609a10 10 0 0 1-2.7 2.69" /><path d="M21.818 10.1a10 10 0 0 1 0 3.8" /><path d="M3.721 6.391a10 10 0 0 1 2.7-2.69" /><path d="M6.391 20.279a10 10 0 0 1-2.69-2.7" /></>,
  "circle-dot": <><circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="1" /></>,
  "circle-help": <><circle cx="12" cy="12" r="9.25" /><path d="M9.4 9.3a2.7 2.7 0 0 1 5.2.9c0 1.8-2.6 2.2-2.6 3.6" /><circle cx="12" cy="16.9" r="1.2" fill="currentColor" stroke="none" /></>,
  "circle-slash": <><circle cx="12" cy="12" r="10" /><line x1="9" x2="15" y1="15" y2="9" /></>,
  "circle-x": <><circle cx="12" cy="12" r="10" /><path d="m15 9-6 6" /><path d="m9 9 6 6" /></>,
  "clipboard": <><rect width="8" height="4" x="8" y="2" rx="1" ry="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /></>,
  "clipboard-paste": <><path d="M11 14h10" /><path d="M16 4h2a2 2 0 0 1 2 2v1.344" /><path d="m17 18 4-4-4-4" /><path d="M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 1.793-1.113" /><rect x="8" y="2" width="8" height="4" rx="1" /></>,
  "clock-3": <><circle cx="12" cy="12" r="9.25" /><path d="M12 6.8V12h3.4" /></>,
  "cloud-check": <><path d="m17 15-5.5 5.5L9 18" /><path d="M5.516 16.07A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 3.501 7.327" /></>,
  "code-xml": <><path d="m18 16 4-4-4-4" /><path d="m6 8-4 4 4 4" /><path d="m14.5 4-5 16" /></>,
  "coffee": <><path d="M10 2v2" /><path d="M14 2v2" /><path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1" /><path d="M6 2v2" /></>,
  "columns-2": <><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M12 3v18" /></>,
  "columns-3": <><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M9 3v18" /><path d="M15 3v18" /></>,
  "compass": <><circle cx="12" cy="12" r="10" /><path d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z" /></>,
  "component": <><path d="M15.536 11.293a1 1 0 0 0 0 1.414l2.376 2.377a1 1 0 0 0 1.414 0l2.377-2.377a1 1 0 0 0 0-1.414l-2.377-2.377a1 1 0 0 0-1.414 0z" /><path d="M2.297 11.293a1 1 0 0 0 0 1.414l2.377 2.377a1 1 0 0 0 1.414 0l2.377-2.377a1 1 0 0 0 0-1.414L6.088 8.916a1 1 0 0 0-1.414 0z" /><path d="M8.916 17.912a1 1 0 0 0 0 1.415l2.377 2.376a1 1 0 0 0 1.414 0l2.377-2.376a1 1 0 0 0 0-1.415l-2.377-2.376a1 1 0 0 0-1.414 0z" /><path d="M8.916 4.674a1 1 0 0 0 0 1.414l2.377 2.376a1 1 0 0 0 1.414 0l2.377-2.376a1 1 0 0 0 0-1.414l-2.377-2.377a1 1 0 0 0-1.414 0z" /></>,
  "contact-round": <><path d="M16 2v2" /><path d="M17.915 22a6 6 0 0 0-12 0" /><path d="M8 2v2" /><circle cx="12" cy="12" r="4" /><rect x="3" y="4" width="18" height="18" rx="2" /></>,
  "contrast": <><circle cx="12" cy="12" r="10" /><path d="M12 18a6 6 0 0 0 0-12v12z" /></>,
  "credit-card": <><rect width="20" height="14" x="2" y="5" rx="2" /><line x1="2" x2="22" y1="10" y2="10" /></>,
  "database": <><ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M3 5V19A9 3 0 0 0 21 19V5" /><path d="M3 12A9 3 0 0 0 21 12" /></>,
  "disc-3": <><circle cx="12" cy="12" r="10" /><path d="M6 12c0-1.7.7-3.2 1.8-4.2" /><circle cx="12" cy="12" r="2" /><path d="M18 12c0 1.7-.7 3.2-1.8 4.2" /></>,
  "edit": <><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z" /></>,
  "ellipsis": <><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /><circle cx="5" cy="12" r="1" /></>,
  "external-link": <><path d="M13.4 4.2h4.4v4.4" /><path d="M17.8 4.2 9.8 12.2" /><path d="M16.8 13.6v4.9a1.9 1.9 0 0 1-1.9 1.9H5.5a1.9 1.9 0 0 1-1.9-1.9V9.1a1.9 1.9 0 0 1 1.9-1.9h4.9" /></>,
  "file-check-2": <><path d="M13.9 3H7.2A2.7 2.7 0 0 0 4.5 5.7v12.6A2.7 2.7 0 0 0 7.2 21h9.6a2.7 2.7 0 0 0 2.7-2.7V8.6a1.6 1.6 0 0 0-.47-1.13l-4.2-4.2A1.6 1.6 0 0 0 13.9 3Z" /><path d="M14 3.2V6.8a1.5 1.5 0 0 0 1.5 1.5h3.6" /><path d="m9.4 13.7 1.9 1.9 3.5-3.6" /></>,
  "file-check-corner": <><path d="M10.5 22H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v6" /><path d="M14 2v5a1 1 0 0 0 1 1h5" /><path d="m14 20 2 2 4-4" /></>,
  "file-clock": <><path d="M16 22h2a2 2 0 0 0 2-2V8a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 14 2H6a2 2 0 0 0-2 2v2.85" /><path d="M14 2v5a1 1 0 0 0 1 1h5" /><path d="M8 14v2.2l1.6 1" /><circle cx="8" cy="16" r="6" /></>,
  "file-down": <><path d="M13.9 3H7.2A2.7 2.7 0 0 0 4.5 5.7v12.6A2.7 2.7 0 0 0 7.2 21h9.6a2.7 2.7 0 0 0 2.7-2.7V8.6a1.6 1.6 0 0 0-.47-1.13l-4.2-4.2A1.6 1.6 0 0 0 13.9 3Z" /><path d="M14 3.2V6.8a1.5 1.5 0 0 0 1.5 1.5h3.6" /><path d="M12 10.6v5.8" /><path d="m9.1 13.6 2.9 2.9 2.9-2.9" /></>,
  "file-pen-line": <><path d="M14.364 13.634a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506l4.013-4.009a1 1 0 0 0-3.004-3.004z" /><path d="M14.487 7.858A1 1 0 0 1 14 7V2" /><path d="M20 19.645V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l2.516 2.516" /><path d="M8 18h1" /></>,
  "file-plus": <><path d="M13.9 3H7.2A2.7 2.7 0 0 0 4.5 5.7v12.6A2.7 2.7 0 0 0 7.2 21h9.6a2.7 2.7 0 0 0 2.7-2.7V8.6a1.6 1.6 0 0 0-.47-1.13l-4.2-4.2A1.6 1.6 0 0 0 13.9 3Z" /><path d="M14 3.2V6.8a1.5 1.5 0 0 0 1.5 1.5h3.6" /><path d="M12 10.8v5.6" /><path d="M9.2 13.6h5.6" /></>,
  "file-search": <><path d="M13.9 3H7.2A2.7 2.7 0 0 0 4.5 5.7v12.6A2.7 2.7 0 0 0 7.2 21h9.6a2.7 2.7 0 0 0 2.7-2.7V8.6a1.6 1.6 0 0 0-.47-1.13l-4.2-4.2A1.6 1.6 0 0 0 13.9 3Z" /><path d="M14 3.2V6.8a1.5 1.5 0 0 0 1.5 1.5h3.6" /><circle cx="10.9" cy="15.1" r="2.9" /><path d="m13 17.2 2 2" /></>,
  "file-text": <><path d="M13.9 3H7.2A2.7 2.7 0 0 0 4.5 5.7v12.6A2.7 2.7 0 0 0 7.2 21h9.6a2.7 2.7 0 0 0 2.7-2.7V8.6a1.6 1.6 0 0 0-.47-1.13l-4.2-4.2A1.6 1.6 0 0 0 13.9 3Z" /><path d="M14 3.2V6.8a1.5 1.5 0 0 0 1.5 1.5h3.6" /><path d="M8.4 12.6h7.2" /><path d="M8.4 16.2h7.2" /></>,
  "filter": <path d="M4.2 5.4h15.6a.9.9 0 0 1 .68 1.49l-5.9 6.85v4.86a.9.9 0 0 1-1.34.79l-2.6-1.5a.9.9 0 0 1-.46-.79v-3.36L4.52 6.89A.9.9 0 0 1 4.2 5.4Z" />,
  "fingerprint": <><path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4" /><path d="M14 13.12c0 2.38 0 6.38-1 8.88" /><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02" /><path d="M2 12a10 10 0 0 1 18-6" /><path d="M2 16h.01" /><path d="M21.8 16c.2-2 .131-5.354 0-6" /><path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2" /><path d="M8.65 22c.21-.66.45-1.32.57-2" /><path d="M9 6.8a6 6 0 0 1 9 5.2v2" /></>,
  "flag": <><path d="M5 3.4v17.2" /><path d="M5 4.6a1 1 0 0 1 1.02-1.16A6.7 6.7 0 0 1 9.5 4.4c2 .8 3.4 2 5.8 2 1.5 0 2.6-.3 3.4-.7.6-.3 1.3.2 1.3.9v7.4a1.4 1.4 0 0 1-.76 1.25 8.9 8.9 0 0 1-3.94.85 8.9 8.9 0 0 1-4.4-1.05A8.9 8.9 0 0 0 7.7 14c-.9 0-1.7.14-2.7.46Z" /></>,
  "flame": <path d="M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4" />,
  "flask-conical": <><path d="M14 2v6a2 2 0 0 0 .245.96l5.51 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.755-2.96l5.51-10.08A2 2 0 0 0 10 8V2" /><path d="M6.453 15h11.094" /><path d="M8.5 2h7" /></>,
  "focus": <><circle cx="12" cy="12" r="3" /><path d="M3 7V5a2 2 0 0 1 2-2h2" /><path d="M17 3h2a2 2 0 0 1 2 2v2" /><path d="M21 17v2a2 2 0 0 1-2 2h-2" /><path d="M7 21H5a2 2 0 0 1-2-2v-2" /></>,
  "folder-plus": <><path d="M3.4 7.2a2.2 2.2 0 0 1 2.2-2.2h4.1a2 2 0 0 1 1.5.7l1.3 1.5h6a2.2 2.2 0 0 1 2.2 2.2v8.1a2.2 2.2 0 0 1-2.2 2.2H5.6a2.2 2.2 0 0 1-2.2-2.2" /><path d="M12 11v5.6" /><path d="M9.2 13.8h5.6" /></>,
  "gauge": <><path d="M4.2 19.4a9.25 9.25 0 1 1 15.6 0" /><path d="m12 14 4-4.6" /></>,
  "gavel": <><path d="m14 13-8.381 8.38a1 1 0 0 1-3.001-3l8.384-8.381" /><path d="m16 16 6-6" /><path d="m21.5 10.5-8-8" /><path d="m8 8 6-6" /><path d="m8.5 7.5 8 8" /></>,
  "git-branch": <><path d="M15 6a9 9 0 0 0-9 9V3" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /></>,
  "github": <><path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" /><path d="M9 18c-4.51 2-5-2-7-2" /></>,
  "globe": <><circle cx="12" cy="12" r="9.25" /><path d="M2.75 12h18.5" /><path d="M12 2.75a14 14 0 0 1 0 18.5" /><path d="M12 2.75a14 14 0 0 0 0 18.5" /></>,
  "grid-3x3": <><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M3 9h18" /><path d="M3 15h18" /><path d="M9 3v18" /><path d="M15 3v18" /></>,
  "grip-vertical": <><circle cx="8.6" cy="6.5" r="1.15" fill="currentColor" stroke="none" /><circle cx="15.4" cy="6.5" r="1.15" fill="currentColor" stroke="none" /><circle cx="8.6" cy="12" r="1.15" fill="currentColor" stroke="none" /><circle cx="15.4" cy="12" r="1.15" fill="currentColor" stroke="none" /><circle cx="8.6" cy="17.5" r="1.15" fill="currentColor" stroke="none" /><circle cx="15.4" cy="17.5" r="1.15" fill="currentColor" stroke="none" /></>,
  "hammer": <><path d="m15 12-9.373 9.373a1 1 0 0 1-3.001-3L12 9" /><path d="m18 15 4-4" /><path d="m21.5 11.5-1.914-1.914A2 2 0 0 1 19 8.172v-.344a2 2 0 0 0-.586-1.414l-1.657-1.657A6 6 0 0 0 12.516 3H9l1.243 1.243A6 6 0 0 1 12 8.485V10l2 2h1.172a2 2 0 0 1 1.414.586L18.5 14.5" /></>,
  "handshake": <><path d="m11 17 2 2a1 1 0 1 0 3-3" /><path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4" /><path d="m21 3 1 11h-2" /><path d="M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3" /><path d="M3 4h8" /></>,
  "hash": <><line x1="4" x2="20" y1="9" y2="9" /><line x1="4" x2="20" y1="15" y2="15" /><line x1="10" x2="8" y1="3" y2="21" /><line x1="16" x2="14" y1="3" y2="21" /></>,
  "headphones": <><path d="M4 14.6v-2.2a8 8 0 0 1 16 0v2.2" /><path d="M4.6 13.6h2.2a1.6 1.6 0 0 1 1.6 1.6v3.4a1.6 1.6 0 0 1-1.6 1.6H6a1.6 1.6 0 0 1-1.6-1.6Z" /><path d="M19.4 13.6h-2.2a1.6 1.6 0 0 0-1.6 1.6v3.4a1.6 1.6 0 0 0 1.6 1.6h.8a1.6 1.6 0 0 0 1.6-1.6Z" /></>,
  "headset": <><path d="M3 11h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5Zm0 0a9 9 0 1 1 18 0m0 0v5a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3Z" /><path d="M21 16v2a4 4 0 0 1-4 4h-5" /></>,
  "heart-handshake": <path d="M19.414 14.414C21 12.828 22 11.5 22 9.5a5.5 5.5 0 0 0-9.591-3.676.6.6 0 0 1-.818.001A5.5 5.5 0 0 0 2 9.5c0 2.3 1.5 4 3 5.5l5.535 5.362a2 2 0 0 0 2.879.052 2.12 2.12 0 0 0-.004-3 2.124 2.124 0 1 0 3-3 2.124 2.124 0 0 0 3.004 0 2 2 0 0 0 0-2.828l-1.881-1.882a2.41 2.41 0 0 0-3.409 0l-1.71 1.71a2 2 0 0 1-2.828 0 2 2 0 0 1 0-2.828l2.823-2.762" />,
  "help": <><circle cx="12" cy="12" r="9.25" /><path d="M9.4 9.3a2.7 2.7 0 0 1 5.2.9c0 1.8-2.6 2.2-2.6 3.6" /><circle cx="12" cy="16.9" r="1.2" fill="currentColor" stroke="none" /></>,
  "history": <><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l4 2" /></>,
  "home": <><path d="M4.6 10.9 11 5a1.45 1.45 0 0 1 2 0l6.4 5.9V18.9a2.4 2.4 0 0 1-2.4 2.4H7a2.4 2.4 0 0 1-2.4-2.4Z" /><path d="M9.6 21.3v-4.9a1.4 1.4 0 0 1 1.4-1.4h2a1.4 1.4 0 0 1 1.4 1.4v4.9" /></>,
  "hourglass": <><path d="M6.5 3.4h11" /><path d="M6.5 20.6h11" /><path d="M7.9 3.4v3.4a2.4 2.4 0 0 0 .7 1.7L12 12l3.4-3.5a2.4 2.4 0 0 0 .7-1.7V3.4" /><path d="M7.9 20.6v-3.4a2.4 2.4 0 0 1 .7-1.7L12 12l3.4 3.5a2.4 2.4 0 0 1 .7 1.7v3.4" /></>,
  "inbox": <><path d="M4.6 12.5h3.6l1.7 2.7h4.2l1.7-2.7h3.6" /><path d="M6.1 3.9h11.8a1.6 1.6 0 0 1 1.55 1.2l2.3 9.35a2.3 2.3 0 0 1 .06.5v3.7a2.3 2.3 0 0 1-2.3 2.3H4.5a2.3 2.3 0 0 1-2.3-2.3V15a2.3 2.3 0 0 1 .06-.5l2.3-9.35A1.6 1.6 0 0 1 6.1 3.9Z" /></>,
  "kanban": <><path d="M5 3v14" /><path d="M12 3v8" /><path d="M19 3v18" /></>,
  "key": <><path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4" /><path d="m21 2-9.6 9.6" /><circle cx="7.5" cy="15.5" r="5.5" /></>,
  "key-round": <><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" /><circle cx="16.5" cy="7.5" r=".5" fill="currentColor" /></>,
  "landmark": <><path d="M10 18v-7" /><path d="M11.119 2.205a2 2 0 0 1 1.762 0l7.84 3.846A.5.5 0 0 1 20.5 7h-17a.5.5 0 0 1-.22-.949z" /><path d="M14 18v-7" /><path d="M18 18v-7" /><path d="M3 22h18" /><path d="M6 18v-7" /></>,
  "layers": <><path d="M12 2.9a2 2 0 0 0-.85.19l-8 3.65a1 1 0 0 0 0 1.82l8 3.65a2 2 0 0 0 1.7 0l8-3.65a1 1 0 0 0 0-1.82l-8-3.65A2 2 0 0 0 12 2.9Z" /><path d="m3.2 12.5-.05.02a1 1 0 0 0 0 1.8l8 3.65a2 2 0 0 0 1.7 0l8-3.65a1 1 0 0 0 0-1.8l-.05-.02" /><path d="m3.2 17.1-.05.02a1 1 0 0 0 0 1.8l8 3.65a2 2 0 0 0 1.7 0l8-3.65a1 1 0 0 0 0-1.8l-.05-.02" /></>,
  "layers-2": <><path d="M13 13.74a2 2 0 0 1-2 0L2.5 8.87a1 1 0 0 1 0-1.74L11 2.26a2 2 0 0 1 2 0l8.5 4.87a1 1 0 0 1 0 1.74z" /><path d="m20 14.285 1.5.845a1 1 0 0 1 0 1.74L13 21.74a2 2 0 0 1-2 0l-8.5-4.87a1 1 0 0 1 0-1.74l1.5-.845" /></>,
  "layout": <><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M3 9h18" /><path d="M9 21V9" /></>,
  "layout-dashboard": <><rect width="7" height="9" x="3" y="3" rx="1" /><rect width="7" height="5" x="14" y="3" rx="1" /><rect width="7" height="9" x="14" y="12" rx="1" /><rect width="7" height="5" x="3" y="16" rx="1" /></>,
  "layout-grid": <><rect width="7" height="7" x="3" y="3" rx="1" /><rect width="7" height="7" x="14" y="3" rx="1" /><rect width="7" height="7" x="14" y="14" rx="1" /><rect width="7" height="7" x="3" y="14" rx="1" /></>,
  "layout-list": <><rect width="7" height="7" x="3" y="3" rx="1" /><rect width="7" height="7" x="3" y="14" rx="1" /><path d="M14 4h7" /><path d="M14 9h7" /><path d="M14 15h7" /><path d="M14 20h7" /></>,
  "layout-template": <><rect width="18" height="7" x="3" y="3" rx="1" /><rect width="9" height="7" x="3" y="14" rx="1" /><rect width="5" height="7" x="16" y="14" rx="1" /></>,
  "library": <><path d="m16 6 4 14" /><path d="M12 6v14" /><path d="M8 8v12" /><path d="M4 4v16" /></>,
  "life-buoy": <><circle cx="12" cy="12" r="10" /><path d="m4.93 4.93 4.24 4.24" /><path d="m14.83 9.17 4.24-4.24" /><path d="m14.83 14.83 4.24 4.24" /><path d="m9.17 14.83-4.24 4.24" /><circle cx="12" cy="12" r="4" /></>,
  "link": <><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></>,
  "link-2": <><path d="M9 17H7A5 5 0 0 1 7 7h2" /><path d="M15 7h2a5 5 0 1 1 0 10h-2" /><line x1="8" x2="16" y1="12" y2="12" /></>,
  "list": <><path d="M3 5h.01" /><path d="M3 12h.01" /><path d="M3 19h.01" /><path d="M8 5h13" /><path d="M8 12h13" /><path d="M8 19h13" /></>,
  "list-checks": <><path d="M13 5h8" /><path d="M13 12h8" /><path d="M13 19h8" /><path d="m3 17 2 2 4-4" /><path d="m3 7 2 2 4-4" /></>,
  "list-filter": <><path d="M2 5h20" /><path d="M6 12h12" /><path d="M9 19h6" /></>,
  "list-ordered": <><path d="M11 5h10" /><path d="M11 12h10" /><path d="M11 19h10" /><path d="M4 4h1v5" /><path d="M4 9h2" /><path d="M6.5 20H3.4c0-1 2.6-1.925 2.6-3.5a1.5 1.5 0 0 0-2.6-1.02" /></>,
  "list-todo": <><path d="M13 5h8" /><path d="M13 12h8" /><path d="M13 19h8" /><path d="m3 17 2 2 4-4" /><rect x="3" y="4" width="6" height="6" rx="1" /></>,
  "loader-circle": <path d="M21 12a9 9 0 1 1-6.219-8.56" />,
  "lock-keyhole": <><circle cx="12" cy="16" r="1" /><rect x="3" y="10" width="18" height="12" rx="2" /><path d="M7 10V7a5 5 0 0 1 10 0v3" /></>,
  "log-in": <><path d="m10 17 5-5-5-5" /><path d="M15 12H3" /><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" /></>,
  "log-out": <><path d="m16 17 5-5-5-5" /><path d="M21 12H9" /><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /></>,
  "mail": <><rect x="2.8" y="4.6" width="18.4" height="14.8" rx="2.6" /><path d="m3.4 7 7.5 5.6a1.8 1.8 0 0 0 2.2 0L20.6 7" /></>,
  "map": <><path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z" /><path d="M15 5.764v15" /><path d="M9 3.236v15" /></>,
  "map-pin": <><path d="M20 10.3c0 5.4-6.2 11-7.48 12.08a.82.82 0 0 1-1.04 0C6.2 21.3 4 15.7 4 10.3a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10.2" r="2.9" /></>,
  "megaphone": <><path d="M11 6a13 13 0 0 0 8.4-2.8A1 1 0 0 1 21 4v12a1 1 0 0 1-1.6.8A13 13 0 0 0 11 14H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" /><path d="M6 14a12 12 0 0 0 2.4 7.2 2 2 0 0 0 3.2-2.4A8 8 0 0 1 10 14" /><path d="M8 6v8" /></>,
  "menu": <><path d="M4 6.5h16" /><path d="M4 12h16" /><path d="M4 17.5h16" /></>,
  "message": <path d="M12 3.4H6.8a3.4 3.4 0 0 0-3.4 3.4v4.8a3.4 3.4 0 0 0 3.4 3.4h1.1l-.5 3.4a.8.8 0 0 0 1.33.72l4.47-3.4H17a3.4 3.4 0 0 0 3.4-3.4V6.8A3.4 3.4 0 0 0 17 3.4Z" />,
  "message-circle": <path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" />,
  "message-square": <path d="M12 3.4H6.8a3.4 3.4 0 0 0-3.4 3.4v4.8a3.4 3.4 0 0 0 3.4 3.4h1.1l-.5 3.4a.8.8 0 0 0 1.33.72l4.47-3.4H17a3.4 3.4 0 0 0 3.4-3.4V6.8A3.4 3.4 0 0 0 17 3.4Z" />,
  "message-square-heart": <><path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" /><path d="M7.5 9.5c0 .687.265 1.383.697 1.844l3.009 3.264a1.14 1.14 0 0 0 .407.314 1 1 0 0 0 .783-.004 1.14 1.14 0 0 0 .398-.31l3.008-3.264A2.77 2.77 0 0 0 16.5 9.5 2.5 2.5 0 0 0 12 8a2.5 2.5 0 0 0-4.5 1.5" /></>,
  "message-square-reply": <><path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" /><path d="m10 8-3 3 3 3" /><path d="M17 14v-1a2 2 0 0 0-2-2H7" /></>,
  "message-square-text": <><path d="M12 3.4H6.8a3.4 3.4 0 0 0-3.4 3.4v4.8a3.4 3.4 0 0 0 3.4 3.4h1.1l-.5 3.4a.8.8 0 0 0 1.33.72l4.47-3.4H17a3.4 3.4 0 0 0 3.4-3.4V6.8A3.4 3.4 0 0 0 17 3.4Z" /><path d="M7.4 8h9.2" /><path d="M7.4 11.6h9.2" /></>,
  "messages": <><path d="M11.6 3.6H5.9a3.1 3.1 0 0 0-3.1 3.1v4.4a3.1 3.1 0 0 0 3.1 3.1h.8l-.35 2.5a.7.7 0 0 0 1.16.62l3.3-3.12H11.6a3.1 3.1 0 0 0 3.1-3.1V6.7a3.1 3.1 0 0 0-3.1-3.1Z" /><path d="M17.3 6.1a3.1 3.1 0 0 1 3.1 3.1v3.2a3.1 3.1 0 0 1-3.1 3.1h-1" /></>,
  "messages-square": <><path d="M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" /><path d="M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1" /></>,
  "mic": <><rect x="9" y="2.6" width="6" height="12" rx="3" /><path d="M5.5 11.2v.8a6.5 6.5 0 0 0 13 0v-.8" /><path d="M12 18.5v2.9" /></>,
  "mic-off": <><rect x="9" y="2.6" width="6" height="12" rx="3" /><path d="M5.5 11.2v.8a6.5 6.5 0 0 0 13 0v-.8" /><path d="M12 18.5v2.9" /><path d="M3.2 3.2 20.8 20.8" /></>,
  "minimize-2": <><path d="m14 10 7-7" /><path d="M20 10h-6V4" /><path d="m3 21 7-7" /><path d="M4 14h6v6" /></>,
  "monitor": <><rect width="20" height="14" x="2" y="3" rx="2" /><line x1="8" x2="16" y1="21" y2="21" /><line x1="12" x2="12" y1="17" y2="21" /></>,
  "monitor-play": <><path d="M15.033 9.44a.647.647 0 0 1 0 1.12l-4.065 2.352a.645.645 0 0 1-.968-.56V7.648a.645.645 0 0 1 .967-.56z" /><path d="M12 17v4" /><path d="M8 21h8" /><rect x="2" y="3" width="20" height="14" rx="2" /></>,
  "moon": <path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401" />,
  "mouse-pointer-2": <path d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z" />,
  "mouse-pointer-click": <><path d="M14 4.1 12 6" /><path d="m5.1 8-2.9-.8" /><path d="m6 12-1.9 2" /><path d="M7.2 2.2 8 5.1" /><path d="M9.037 9.69a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z" /></>,
  "notebook-pen": <><path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4" /><path d="M2 6h4" /><path d="M2 10h4" /><path d="M2 14h4" /><path d="M2 18h4" /><path d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z" /></>,
  "notebook-text": <><path d="M2 6h4" /><path d="M2 10h4" /><path d="M2 14h4" /><path d="M2 18h4" /><rect width="16" height="20" x="4" y="2" rx="2" /><path d="M9.5 8h5" /><path d="M9.5 12H16" /><path d="M9.5 16H14" /></>,
  "octagon-alert": <><path d="M12 16h.01" /><path d="M12 8v4" /><path d="M15.312 2a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586l-4.688-4.688A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2z" /></>,
  "package": <><path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z" /><path d="M12 22V12" /><polyline points="3.29 7 12 12 20.71 7" /><path d="m7.5 4.27 9 5.15" /></>,
  "paint-bucket": <><path d="M11 7 6 2" /><path d="M18.992 12H2.041" /><path d="M21.145 18.38A3.34 3.34 0 0 1 20 16.5a3.3 3.3 0 0 1-1.145 1.88c-.575.46-.855 1.02-.855 1.595A2 2 0 0 0 20 22a2 2 0 0 0 2-2.025c0-.58-.285-1.13-.855-1.595" /><path d="m8.5 4.5 2.148-2.148a1.205 1.205 0 0 1 1.704 0l7.296 7.296a1.205 1.205 0 0 1 0 1.704l-7.592 7.592a3.615 3.615 0 0 1-5.112 0l-3.888-3.888a3.615 3.615 0 0 1 0-5.112L5.67 7.33" /></>,
  "palette": <><path d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z" /><circle cx="13.5" cy="6.5" r=".5" fill="currentColor" /><circle cx="17.5" cy="10.5" r=".5" fill="currentColor" /><circle cx="6.5" cy="12.5" r=".5" fill="currentColor" /><circle cx="8.5" cy="7.5" r=".5" fill="currentColor" /></>,
  "panel-left": <><rect x="3" y="3.4" width="18" height="17.2" rx="2.6" /><path d="M9.4 3.4v17.2" /></>,
  "panel-left-close": <><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M9 3v18" /><path d="m16 15-3-3 3-3" /></>,
  "panel-right": <><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M15 3v18" /></>,
  "pen-line": <><path d="M13 21h8" /><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" /></>,
  "pen-tool": <><path d="M15.707 21.293a1 1 0 0 1-1.414 0l-1.586-1.586a1 1 0 0 1 0-1.414l5.586-5.586a1 1 0 0 1 1.414 0l1.586 1.586a1 1 0 0 1 0 1.414z" /><path d="m18 13-1.375-6.874a1 1 0 0 0-.746-.776L3.235 2.028a1 1 0 0 0-1.207 1.207L5.35 15.879a1 1 0 0 0 .776.746L13 18" /><path d="m2.3 2.3 7.286 7.286" /><circle cx="11" cy="11" r="2" /></>,
  "pencil-ruler": <><path d="M13 7 8.7 2.7a2.41 2.41 0 0 0-3.4 0L2.7 5.3a2.41 2.41 0 0 0 0 3.4L7 13" /><path d="m8 6 2-2" /><path d="m18 16 2-2" /><path d="m17 11 4.3 4.3c.94.94.94 2.46 0 3.4l-2.6 2.6c-.94.94-2.46.94-3.4 0L11 17" /><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" /><path d="m15 5 4 4" /></>,
  "percent": <><line x1="19" x2="5" y1="5" y2="19" /><circle cx="6.5" cy="6.5" r="2.5" /><circle cx="17.5" cy="17.5" r="2.5" /></>,
  "phone": <path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384" />,
  "phone-call": <><path d="M13 2a9 9 0 0 1 9 9" /><path d="M13 6a5 5 0 0 1 5 5" /><path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384" /></>,
  "phone-incoming": <><path d="M16 2v6h6" /><path d="m22 2-6 6" /><path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384" /></>,
  "phone-missed": <><path d="m16 2 6 6" /><path d="m22 2-6 6" /><path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384" /></>,
  "phone-off": <><path d="M10.1 13.9a14 14 0 0 0 3.732 2.668 1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2 18 18 0 0 1-12.728-5.272" /><path d="M22 2 2 22" /><path d="M4.76 13.582A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 .244.473" /></>,
  "phone-outgoing": <><path d="m16 8 6-6" /><path d="M22 8V2h-6" /><path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384" /></>,
  "pie": <><path d="M21 12c.552 0 1.005-.449.95-.998a10 10 0 0 0-8.953-8.951c-.55-.055-.998.398-.998.95v8a1 1 0 0 0 1 1z" /><path d="M21.21 15.89A10 10 0 1 1 8 2.83" /></>,
  "plane": <path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z" />,
  "plug": <><path d="M12 22v-5" /><path d="M15 8V2" /><path d="M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z" /><path d="M9 8V2" /></>,
  "radar": <><path d="M19.07 4.93A10 10 0 0 0 6.99 3.34" /><path d="M4 6h.01" /><path d="M2.29 9.62A10 10 0 1 0 21.31 8.35" /><path d="M16.24 7.76A6 6 0 1 0 8.23 16.67" /><path d="M12 18h.01" /><path d="M17.99 11.66A6 6 0 0 1 15.77 16.67" /><circle cx="12" cy="12" r="2" /><path d="m13.41 10.59 5.66-5.66" /></>,
  "receipt": <><path d="M12 17V7" /><path d="M16 8h-6a2 2 0 0 0 0 4h4a2 2 0 0 1 0 4H8" /><path d="M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z" /></>,
  "recording": <><circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="1" /></>,
  "redo-2": <><path d="M20 9.1v4.6h-4.6" /><path d="M19.7 13.6a8.1 8.1 0 1 1-2.4-6.4L20 8.2" /></>,
  "refresh": <><path d="M20.4 7.6v4.6h-4.6" /><path d="M20.1 12a8.1 8.1 0 1 0-2.4 6.4" /></>,
  "refresh-cw": <><path d="M20.4 7.6v4.6h-4.6" /><path d="M20.1 12a8.1 8.1 0 1 0-2.4 6.4" /></>,
  "replace": <><path d="M14 4a1 1 0 0 1 1-1" /><path d="M15 10a1 1 0 0 1-1-1" /><path d="M21 4a1 1 0 0 0-1-1" /><path d="M21 9a1 1 0 0 1-1 1" /><path d="m3 7 3 3 3-3" /><path d="M6 10V5a2 2 0 0 1 2-2h2" /><rect x="3" y="14" width="7" height="7" rx="1" /></>,
  "rocket": <><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" /><path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09" /><path d="M9 12a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.4 22.4 0 0 1-4 2z" /><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 .05 5 .05" /></>,
  "rotate-ccw": <><path d="M4 9.1v4.6h4.6" /><path d="M4.3 13.6a8.1 8.1 0 1 0 2.4-6.4L4 8.2" /></>,
  "rotate-cw": <><path d="M20 9.1v4.6h-4.6" /><path d="M19.7 13.6a8.1 8.1 0 1 1-2.4-6.4L20 8.2" /></>,
  "route": <><circle cx="6" cy="19" r="3" /><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15" /><circle cx="18" cy="5" r="3" /></>,
  "rows-3": <><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M21 9H3" /><path d="M21 15H3" /></>,
  "ruler": <><path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0Z" /><path d="m14.5 12.5 2-2" /><path d="m11.5 9.5 2-2" /><path d="m8.5 6.5 2-2" /><path d="m17.5 15.5 2-2" /></>,
  "save": <><path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" /><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7" /><path d="M7 3v4a1 1 0 0 0 1 1h7" /></>,
  "scale": <><path d="M12 3v18" /><path d="m19 8 3 8a5 5 0 0 1-6 0zV7" /><path d="M3 7h1a17 17 0 0 0 8-2 17 17 0 0 0 8 2h1" /><path d="m5 8 3 8a5 5 0 0 1-6 0zV7" /><path d="M7 21h10" /></>,
  "scan-line": <><path d="M3 7V5a2 2 0 0 1 2-2h2" /><path d="M17 3h2a2 2 0 0 1 2 2v2" /><path d="M21 17v2a2 2 0 0 1-2 2h-2" /><path d="M7 21H5a2 2 0 0 1-2-2v-2" /><path d="M7 12h10" /></>,
  "server": <><rect width="20" height="8" x="2" y="2" rx="2" ry="2" /><rect width="20" height="8" x="2" y="14" rx="2" ry="2" /><line x1="6" x2="6.01" y1="6" y2="6" /><line x1="6" x2="6.01" y1="18" y2="18" /></>,
  "settings": <><path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" /><circle cx="12" cy="12" r="3" /></>,
  "settings-2": <><path d="M14 17H5" /><path d="M19 7h-9" /><circle cx="17" cy="17" r="3" /><circle cx="7" cy="7" r="3" /></>,
  "shapes": <><path d="M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z" /><rect x="3" y="14" width="7" height="7" rx="1" /><circle cx="17.5" cy="17.5" r="3.5" /></>,
  "share-2": <><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><line x1="8.59" x2="15.42" y1="13.51" y2="17.49" /><line x1="15.41" x2="8.59" y1="6.51" y2="10.49" /></>,
  "shield": <path d="M12 2.9 4.9 5.4a1.2 1.2 0 0 0-.8 1.13v5.2c0 4.6 3.2 7.7 7 9.3.6.25 1.25.25 1.85 0 3.8-1.6 7-4.7 7-9.3V6.53a1.2 1.2 0 0 0-.8-1.13Z" />,
  "shield-alert": <><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /><path d="M12 8v4" /><path d="M12 16h.01" /></>,
  "shield-check": <><path d="M12 2.9 4.9 5.4a1.2 1.2 0 0 0-.8 1.13v5.2c0 4.6 3.2 7.7 7 9.3.6.25 1.25.25 1.85 0 3.8-1.6 7-4.7 7-9.3V6.53a1.2 1.2 0 0 0-.8-1.13Z" /><path d="m8.7 12 2.4 2.4 4.3-4.4" /></>,
  "signature": <><path d="M13 21h8" /><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" /></>,
  "siren": <><path d="M7 18v-6a5 5 0 1 1 10 0v6" /><path d="M5 21a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2z" /><path d="M21 12h1" /><path d="M18.5 4.5 18 5" /><path d="M2 12h1" /><path d="M12 2v1" /><path d="m4.929 4.929.707.707" /><path d="M12 12v6" /></>,
  "skip": <><path d="M21 4v16" /><path d="M6.029 4.285A2 2 0 0 0 3 6v12a2 2 0 0 0 3.029 1.715l9.997-5.998a2 2 0 0 0 .003-3.432z" /></>,
  "sliders-horizontal": <><path d="M4.2 7.3h15.6" /><circle cx="15.4" cy="7.3" r="2.7" fill="currentColor" stroke="none" /><path d="M4.2 16.7h15.6" /><circle cx="8.6" cy="16.7" r="2.7" fill="currentColor" stroke="none" /></>,
  "smartphone": <><rect width="14" height="20" x="5" y="2" rx="2" ry="2" /><path d="M12 18h.01" /></>,
  "snowflake": <><path d="m10 20-1.25-2.5L6 18" /><path d="M10 4 8.75 6.5 6 6" /><path d="m14 20 1.25-2.5L18 18" /><path d="m14 4 1.25 2.5L18 6" /><path d="m17 21-3-6h-4" /><path d="m17 3-3 6 1.5 3" /><path d="M2 12h6.5L10 9" /><path d="m20 10-1.5 2 1.5 2" /><path d="M22 12h-6.5L14 15" /><path d="m4 10 1.5 2L4 14" /><path d="m7 21 3-6-1.5-3" /><path d="m7 3 3 6h4" /></>,
  "sort": <><path d="m3 16 4 4 4-4" /><path d="M7 20V4" /><path d="M11 4h10" /><path d="M11 8h7" /><path d="M11 12h4" /></>,
  "sparkles": <><path d="M 11.4 2.8 C 11.72 11.39 11.71 11.38 20.3 11.7 C 19.98 20.29 19.99 20.28 11.4 20.6 C 11.08 12.01 11.09 12.02 2.5 11.7 C 2.82 3.11 2.81 3.12 11.4 2.8 Z" fill="currentColor" stroke="none" /><path d="M 20.1 1.2 C 20.42 3.53 20.67 3.78 23 4.1 C 22.68 6.43 22.43 6.68 20.1 7 C 19.78 4.67 19.53 4.42 17.2 4.1 C 17.52 1.77 17.77 1.52 20.1 1.2 Z" fill="currentColor" stroke="none" /></>,
  "split": <><path d="M16 3h5v5" /><path d="M8 3H3v5" /><path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3" /><path d="m15 9 6-6" /></>,
  "square": <rect width="18" height="18" x="3" y="3" rx="2" />,
  "square-check-big": <><path d="M21 10.656V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12.344" /><path d="m9 11 3 3L22 4" /></>,
  "square-dashed": <><path d="M5 3a2 2 0 0 0-2 2" /><path d="M19 3a2 2 0 0 1 2 2" /><path d="M21 19a2 2 0 0 1-2 2" /><path d="M5 21a2 2 0 0 1-2-2" /><path d="M9 3h1" /><path d="M9 21h1" /><path d="M14 3h1" /><path d="M14 21h1" /><path d="M3 9v1" /><path d="M21 9v1" /><path d="M3 14v1" /><path d="M21 14v1" /></>,
  "square-pen": <><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z" /></>,
  "star": <path d="m12 3 2.7 5.46 6.1.89-4.4 4.29 1.04 6.06L12 16.87l-5.44 2.83 1.04-6.06L3.2 9.35l6.1-.89Z" />,
  "stop": <rect x="5" y="5" width="14" height="14" rx="2.8" fill="currentColor" stroke="none" />,
  "sun": <><circle cx="12" cy="12" r="4" /><path d="M12 2v2" /><path d="M12 20v2" /><path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" /><path d="M2 12h2" /><path d="M20 12h2" /><path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" /></>,
  "table-2": <path d="M9 3H5a2 2 0 0 0-2 2v4m6-6h10a2 2 0 0 1 2 2v4M9 3v18m0 0h10a2 2 0 0 0 2-2V9M9 21H5a2 2 0 0 1-2-2V9m0 0h18" />,
  "tag": <><path d="M3.9 11.27V4.9a1 1 0 0 1 1-1h6.37a1.6 1.6 0 0 1 1.13.47l7.1 7.1a1.6 1.6 0 0 1 0 2.26l-5.77 5.77a1.6 1.6 0 0 1-2.26 0l-7.1-7.1a1.6 1.6 0 0 1-.47-1.13Z" /><circle cx="7.8" cy="7.8" r="1.3" fill="currentColor" stroke="none" /></>,
  "tags": <><path d="M13.172 2a2 2 0 0 1 1.414.586l6.71 6.71a2.4 2.4 0 0 1 0 3.408l-4.592 4.592a2.4 2.4 0 0 1-3.408 0l-6.71-6.71A2 2 0 0 1 6 9.172V3a1 1 0 0 1 1-1z" /><path d="M2 7v6.172a2 2 0 0 0 .586 1.414l6.71 6.71a2.4 2.4 0 0 0 3.191.193" /><circle cx="10.5" cy="6.5" r=".5" fill="currentColor" /></>,
  "target": <><circle cx="12" cy="12" r="9.25" /><circle cx="12" cy="12" r="5.4" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /></>,
  "text": <><path d="M21 5H3" /><path d="M15 12H3" /><path d="M17 19H3" /></>,
  "timer": <><path d="M10 2.6h4" /><circle cx="12" cy="14" r="7.8" /><path d="M12 14l2.9-3.1" /></>,
  "toggle-left": <><circle cx="9" cy="12" r="3" /><rect width="20" height="14" x="2" y="5" rx="7" /></>,
  "toggle-right": <><circle cx="15" cy="12" r="3" /><rect width="20" height="14" x="2" y="5" rx="7" /></>,
  "trash": <><path d="M4.6 6.6h14.8" /><path d="M9.3 3.4h5.4a1.2 1.2 0 0 1 1.2 1.2v2H8.1v-2a1.2 1.2 0 0 1 1.2-1.2Z" /><path d="M6.3 6.6 7 19.2a1.9 1.9 0 0 0 1.9 1.8h6.2a1.9 1.9 0 0 0 1.9-1.8l.7-12.6" /><path d="M10 10.6v6" /><path d="M14 10.6v6" /></>,
  "trash-2": <><path d="M10 11v6" /><path d="M14 11v6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /><path d="M3 6h18" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></>,
  "trending-up": <><path d="M3.8 16.4 9.5 10.7l3.5 3.5 6.7-6.7" /><path d="M14.2 7.2h5.9v5.9" /></>,
  "triangle-alert": <><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></>,
  "trophy": <><path d="M10 14.66v1.626a2 2 0 0 1-.976 1.696A5 5 0 0 0 7 21.978" /><path d="M14 14.66v1.626a2 2 0 0 0 .976 1.696A5 5 0 0 1 17 21.978" /><path d="M18 9h1.5a1 1 0 0 0 0-5H18" /><path d="M4 22h16" /><path d="M6 9a6 6 0 0 0 12 0V3a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1z" /><path d="M6 9H4.5a1 1 0 0 1 0-5H6" /></>,
  "type": <><path d="M12 4v16" /><path d="M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2" /><path d="M9 20h6" /></>,
  "undo-2": <><path d="M4 9.1v4.6h4.6" /><path d="M4.3 13.6a8.1 8.1 0 1 0 2.4-6.4L4 8.2" /></>,
  "unlock": <><rect x="4.4" y="10.2" width="15.2" height="10.4" rx="2.6" /><path d="M8 10.2V7.4a4 4 0 0 1 7.7-1.5" /><circle cx="12" cy="14.6" r="1.2" fill="currentColor" stroke="none" /><path d="M12 15.8v1.8" /></>,
  "user-check": <><path d="m16 11 2 2 4-4" /><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /></>,
  "user-plus": <><circle cx="10" cy="8.1" r="4.1" /><path d="M4.4 20.8v-.9a5 5 0 0 1 5-5h1.2" /><path d="M18.6 13.4v5.8" /><path d="M15.7 16.3h5.8" /></>,
  "user-round": <><circle cx="12" cy="8" r="5" /><path d="M20 21a8 8 0 0 0-16 0" /></>,
  "user-x": <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><line x1="17" x2="22" y1="8" y2="13" /><line x1="22" x2="17" y1="8" y2="13" /></>,
  "video": <><path d="M5.2 6h7.6a2.6 2.6 0 0 1 2.6 2.6v6.8a2.6 2.6 0 0 1-2.6 2.6H5.2a2.6 2.6 0 0 1-2.6-2.6V8.6A2.6 2.6 0 0 1 5.2 6" /><path d="m15.6 10.6 4.1-2.8a1 1 0 0 1 1.55.82v6.76a1 1 0 0 1-1.55.82l-4.1-2.8" /></>,
  "volume": <><path d="M11.2 4.9a.75.75 0 0 0-1.23-.57L6.4 8H4a1.4 1.4 0 0 0-1.4 1.4v5.2A1.4 1.4 0 0 0 4 16h2.4l3.57 3.67a.75.75 0 0 0 1.23-.57Z" /><path d="M15 9.4a4.2 4.2 0 0 1 0 5.2" /><path d="M15 7.4a6.5 6.5 0 0 1 0 9.2" /></>,
  "volume-x": <><path d="M11.2 4.9a.75.75 0 0 0-1.23-.57L6.4 8H4a1.4 1.4 0 0 0-1.4 1.4v5.2A1.4 1.4 0 0 0 4 16h2.4l3.57 3.67a.75.75 0 0 0 1.23-.57Z" /><path d="m16.4 9.6 4.8 4.8" /><path d="m21.2 9.6-4.8 4.8" /></>,
  "wallet": <><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" /><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" /></>,
  "wifi-off": <><path d="M12 20h.01" /><path d="M8.5 16.429a5 5 0 0 1 7 0" /><path d="M5 12.859a10 10 0 0 1 5.17-2.69" /><path d="M19 12.859a10 10 0 0 0-2.007-1.523" /><path d="M2 8.82a15 15 0 0 1 4.177-2.643" /><path d="M22 8.82a15 15 0 0 0-11.288-3.764" /><path d="m2 2 20 20" /></>,
  "workflow": <><rect width="8" height="8" x="3" y="3" rx="2" /><path d="M7 11v4a2 2 0 0 0 2 2h4" /><rect width="8" height="8" x="13" y="13" rx="2" /></>,
  "x-circle": <><circle cx="12" cy="12" r="9.25" /><path d="m8.9 8.9 6.2 6.2" /><path d="m15.1 8.9-6.2 6.2" /></>,
  "zap": <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />,
  // Text formatting, for the editor's toolbar and slash list.
  "bold": <path d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8" />,
  "italic": <><line x1="19" x2="10" y1="4" y2="4" /><line x1="14" x2="5" y1="20" y2="20" /><line x1="15" x2="9" y1="4" y2="20" /></>,
  "underline": <><path d="M6 4v6a6 6 0 0 0 12 0V4" /><line x1="4" x2="20" y1="20" y2="20" /></>,
  "strikethrough": <><path d="M16 4H9a3 3 0 0 0-2.83 4" /><path d="M14 12a4 4 0 0 1 0 8H6" /><line x1="4" x2="20" y1="12" y2="12" /></>,
  "code": <><path d="m16 18 6-6-6-6" /><path d="m8 6-6 6 6 6" /></>,
  "text-quote": <><path d="M17 5H3" /><path d="M21 12H8" /><path d="M21 19H8" /><path d="M3 12v7" /></>,
  "heading-1": <><path d="M4 12h8" /><path d="M4 18V6" /><path d="M12 18V6" /><path d="m17 12 3-2v8" /></>,
  "heading-2": <><path d="M4 12h8" /><path d="M4 18V6" /><path d="M12 18V6" /><path d="M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1" /></>,
  "heading-3": <><path d="M4 12h8" /><path d="M4 18V6" /><path d="M12 18V6" /><path d="M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2" /><path d="M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2" /></>,
  "pilcrow": <><path d="M13 4v16" /><path d="M17 4v16" /><path d="M19 4H9.5a4.5 4.5 0 0 0 0 9H13" /></>,
  "link-2-off": <><path d="M9 17H7A5 5 0 0 1 7 7" /><path d="M15 7h2a5 5 0 0 1 4 8" /><line x1="8" x2="12" y1="12" y2="12" /><line x1="2" x2="22" y1="2" y2="22" /></>,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export const ICON_NAMES = Object.keys(ICONS) as IconName[];

/** Renders a decorative suite icon using the shared 24-unit SVG geometry. */
export function Icon({ name, size = 16, className }: {
  /** Name of a glyph in the shared icon catalogue. */
  name: IconName;
  /** Rendered width and height in pixels; defaults to 16. */
  size?: number;
  /** Additional classes on the SVG element. */
  className?: string;
}) {
  return (
    <svg
      className={cx("fx-icon", className)}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name]}
    </svg>
  );
}

/**
 * Sign-in provider marks. These are other companies' logos, not interface
 * glyphs: they keep the provider's own colours (their brand rules forbid a
 * recolour), so they sit outside ICONS and its `currentColor` stroke. Drawn at
 * the size of a button's text and decorative, because the button's words
 * ("Continue with Google") are its name. Pulse's sign-in uses GoogleMark; the
 * same pair serves every product that draws a Google or Microsoft door.
 */
export function GoogleMark({ size = 16, className }: {
  /** Rendered width and height in pixels; defaults to 16. */
  size?: number;
  /** Additional classes on the SVG element. */
  className?: string;
}) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.02-3.7H.96v2.34A9 9 0 0 0 9 18Z" />
      <path fill="#FBBC05" d="M3.98 10.72a5.4 5.4 0 0 1 0-3.44V4.94H.96a9 9 0 0 0 0 8.12l3.02-2.34Z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.46 3.44 1.35l2.58-2.58C13.46.9 11.43 0 9 0A9 9 0 0 0 .96 4.94l3.02 2.34C4.68 5.16 6.66 3.58 9 3.58Z" />
    </svg>
  );
}

/** Microsoft's four squares, on the same terms as GoogleMark. */
export function MicrosoftMark({ size = 16, className }: {
  /** Rendered width and height in pixels; defaults to 16. */
  size?: number;
  /** Additional classes on the SVG element. */
  className?: string;
}) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 21 21" aria-hidden="true" focusable="false">
      <rect x="1" y="1" width="9" height="9" fill="#F25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
      <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
      <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
    </svg>
  );
}
