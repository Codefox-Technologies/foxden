/**
 * tsx's esbuild can rewrite inner functions as `__name(fn, "name")`, and Playwright serializes the function
 * without that module-scope helper, so `page.evaluate(fn)` throws in the page. This adds the helper to the
 * source.
 */
export function serializedPageCall<TArg, TResult>(
  fn: (arg: TArg) => TResult,
  arg: TArg
): string {
  const serializedArg = JSON.stringify(arg);
  if (serializedArg === undefined) {
    throw new TypeError("page-evaluate argument must be JSON-serializable");
  }
  return `(() => {
  var __name = (fn) => fn;
  return (${fn.toString()})(${serializedArg});
})()`;
}
