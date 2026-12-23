/** What this runtime's Intl can format a money cell in. */
export function isCurrency(code: string): boolean {
  if (!/^[A-Z]{3}$/.test(code)) return false;
  try {
    return (Intl.supportedValuesOf("currency") as string[]).includes(code);
  } catch {
    return true;
  }
}
