export type PlainWord = { term: string; match: string; why?: string; instead?: string | null; seen?: string; exact?: boolean };
export type PlainWordsList = { suite: PlainWord[]; identifiers: PlainWord[]; products: Record<string, PlainWord[]> };
export type PlainWordsHit = { term: string; text: string; instead: string | null };
export function plainWordsFor(list: PlainWordsList, options?: { product?: string; extra?: PlainWord[] }): PlainWord[];
export function findPlainWords(text: string, entries: readonly PlainWord[]): PlainWordsHit[];
