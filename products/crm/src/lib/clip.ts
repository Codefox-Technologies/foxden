/**
 * With a note saying how much was left out. A client truncates a result past its token budget silently and
 * from the end, where the newest rows sit. Anything that is not a string passes through untouched.
 */
export function clip<T>(text: T, max: number): T | string {
  if (typeof text !== "string" || text.length <= max) return text;
  return `${text.slice(0, max)}… [${text.length - max} more characters]`;
}
