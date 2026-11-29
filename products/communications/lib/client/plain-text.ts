/**
 * A Markdown body as one line of plain text, for the places that show a glimpse of it rather than render it: the
 * inbox row's last message and a knowledge passage's snippet. Rendering Markdown there is wrong (a heading in a list
 * row) and showing it raw is worse (`**`, `#`, `[text](url)`), so the marks go and the words stay.
 *
 * ponytail: patterns, not a parser. Covers what replies and knowledge text use (headings, quotes, lists, emphasis,
 * code, links, images, rules, table pipes); a construct it misses shows its marks, as every preview did before.
 */
export function plainText(markdown: string): string {
  return markdown
    .replace(/^\s*```[^\n]*$/gm, "") // code fence lines
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1") // images keep their alt text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // links keep their text
    .replace(/^\s*([-*_])(\s*\1){2,}\s*$/gm, "") // horizontal rules
    .replace(/^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-*:?\s*$/gm, "") // a table's separator row
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, "") // headings, quotes, list markers
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2") // strong
    .replace(/(?<![\w*])\*(?=\S)(.+?)(?<=\S)\*(?![\w*])/g, "$1") // emphasis
    .replace(/(?<![\w_])_(?=\S)(.+?)(?<=\S)_(?![\w_])/g, "$1") // emphasis, but snake_case stays
    .replace(/~~(.+?)~~/g, "$1") // strikethrough
    .replace(/`([^`]+)`/g, "$1") // inline code
    .replace(/\s*\|\s*/g, " ") // table cells
    .replace(/\s+/g, " ")
    .trim();
}
