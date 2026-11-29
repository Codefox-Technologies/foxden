const MAX_KEY_LENGTH = 64;

export function deriveKey(label: string): string {
  let key = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (key === "" || /^\d/.test(key)) key = `f_${key}`;
  return key.slice(0, MAX_KEY_LENGTH);
}

export function dedupeKey(key: string, taken: Set<string>): string {
  if (!taken.has(key)) return key;

  for (let suffix = 2; ; suffix += 1) {
    const ending = `_${suffix}`;
    const candidate = `${key.slice(0, MAX_KEY_LENGTH - ending.length)}${ending}`;
    if (!taken.has(candidate)) return candidate;
  }
}
