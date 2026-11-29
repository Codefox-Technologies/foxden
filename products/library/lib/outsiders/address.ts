/** One address, in the form it is compared and stored in; null for something that is not one. Pure, so a client screen (a pasted list of people) reads an address as the server does. */
export function normaliseAddress(input: string): string | null {
  const a = input.trim().toLowerCase();
  return a.length <= 320 && /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z0-9-]{2,}$/.test(a) ? a : null;
}
