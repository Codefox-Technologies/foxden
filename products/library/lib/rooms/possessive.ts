/** "Sales' pages", "Apex's pages": a name's possessive as en-GB writes it, the apostrophe alone after a final s. Pure. */
export const possessive = (name: string): string => (/s$/i.test(name.trim()) ? `${name.trim()}'` : `${name.trim()}'s`);
