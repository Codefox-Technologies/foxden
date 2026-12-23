let cached: Promise<boolean> | undefined;

export function heicSupported(): Promise<boolean> {
  return (cached ??= import("sharp").then(
    (m) => !!m.default.format.heif?.input?.buffer,
    () => false,
  ));
}
