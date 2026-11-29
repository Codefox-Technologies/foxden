/**
 * Serialize a page-context function as a self-contained expression.
 *
 * The bot runs TypeScript through `tsx`, whose esbuild keepNames transform can
 * rewrite inner functions as `__name(fn, "name")`. Playwright serializes only
 * the supplied function object, not that module-scope helper, so passing the
 * function directly to `page.evaluate` fails in Chromium with
 * `ReferenceError: __name is not defined`.
 *
 * Keep this prelude in the exact source evaluated by the page. It is harmless
 * when a future transform no longer emits `__name`, and mirrors the established
 * camera/CSRC init-script boundary.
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
