/**
 * The screens' size only: each MCP tool keeps its own page size, and a list passes this as its limit, never changing
 * its area's default. A list whose rows stack on a phone grew past 30,000px at 100 a page.
 */
export const LIST_PAGE = 25;
