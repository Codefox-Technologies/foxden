/**
 * Every link the document holds goes nowhere: a `<base target="_blank">` first in its head, which the sandbox (no
 * popups) refuses to open, so a pressed link neither leaves the preview nor loads a page inside it. A phone's
 * frame also keeps scrollbars from taking room.
 */
export function inertDocument(html: string, opts: { overlayScrollbars?: boolean } = {}): string {
  // A phone's scrollbars float over the page and take no room; a desktop browser's would narrow the document.
  const base = `<base target="_blank">${opts.overlayScrollbars ? '<style>html{scrollbar-width:none}</style>' : ''}`;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) return `${html.slice(0, head.index + head[0].length)}${base}${html.slice(head.index + head[0].length)}`;
  return `${base}${html}`;
}
