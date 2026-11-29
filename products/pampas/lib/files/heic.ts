/**
 * Whether this deployment's sharp can take HEIC/HEIF input (ruling 1:
 * when it can't, HEIC uploads are refused at admission rather than
 * accepted and left unviewable). Memoised — sharp loads once per process.
 */
let cached: Promise<boolean> | undefined;

export function heicSupported(): Promise<boolean> {
  return (cached ??= import("sharp").then(
    (m) => !!m.default.format.heif?.input?.buffer,
    () => false,
  ));
}
