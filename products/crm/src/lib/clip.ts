/**
 * Long free text cut to `max` characters for a list row, with a note saying
 * how much was left out. A list is read to choose a row; reading one row whole
 * is what the get_* tools (or a list's own single-row input) are for, and a
 * client truncates a result past its token budget anyway: silently, and from
 * the end, which is where the newest rows sit. Anything that is not a string
 * passes through untouched.
 */
export function clip<T>(text: T, max: number): T | string {
  if (typeof text !== "string" || text.length <= max) return text;
  return `${text.slice(0, max)}… [${text.length - max} more characters]`;
}
