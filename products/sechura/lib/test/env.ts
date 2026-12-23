/**
 * Returns the undo. Call it at the top of the file, before anything calls `env()` (parsed once per file),
 * and pass the undo to `afterAll`, so nothing leaks into the next file a worker runs.
 */
export function setEnv(vars: Record<string, string | undefined>): () => void {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const apply = (values: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(values)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  apply(vars);
  return () => apply(before);
}
