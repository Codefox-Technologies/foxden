export interface FontCatalogEntry {
  id: string;
  family: string;
  css2: string;
}

const css2 = (family: string) =>
  `https://fonts.googleapis.com/css2?family=${family}:wght@400;500;600;700&display=swap`;

export const FONT_CATALOG: ReadonlyArray<FontCatalogEntry> = [
  { id: "inter", family: "Inter", css2: css2("Inter") },
  { id: "sora", family: "Sora", css2: css2("Sora") },
  { id: "source-sans-3", family: "Source Sans 3", css2: css2("Source+Sans+3") },
  { id: "fraunces", family: "Fraunces", css2: css2("Fraunces") },
  { id: "space-grotesk", family: "Space Grotesk", css2: css2("Space+Grotesk") },
  { id: "ibm-plex-sans", family: "IBM Plex Sans", css2: css2("IBM+Plex+Sans") },
  { id: "ibm-plex-serif", family: "IBM Plex Serif", css2: css2("IBM+Plex+Serif") },
  { id: "lora", family: "Lora", css2: css2("Lora") },
  { id: "work-sans", family: "Work Sans", css2: css2("Work+Sans") },
  { id: "dm-sans", family: "DM Sans", css2: css2("DM+Sans") },
  { id: "spectral", family: "Spectral", css2: css2("Spectral") },
  { id: "manrope", family: "Manrope", css2: css2("Manrope") },
  { id: "karla", family: "Karla", css2: css2("Karla") },
  { id: "libre-franklin", family: "Libre Franklin", css2: css2("Libre+Franklin") },
  { id: "newsreader", family: "Newsreader", css2: css2("Newsreader") },
  { id: "jetbrains-mono", family: "JetBrains Mono", css2: css2("JetBrains+Mono") },
];
