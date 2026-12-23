/** Which products keep their file bytes in Library. Dependency-free: the suite's link table names it. */
import type { AppId } from "../contracts/events.ts";

/**
 * `management` is Admin. Adding a product also needs its keys in its manifest, env example and compose file, and
 * Library's `FILES_SECRET_<APP>`. Library writes its own store directly.
 */
export const LIBRARY_OBJECT_APPS = [
  "fennec", "corsac", "pampas", "communications", "management", "pulse",
  "growth",
  "sechura",
] as const satisfies readonly AppId[];

export type LibraryObjectApp = (typeof LIBRARY_OBJECT_APPS)[number];

export const isLibraryObjectApp = (app: string): app is LibraryObjectApp =>
  (LIBRARY_OBJECT_APPS as readonly string[]).includes(app);

/** One secret per product, shared with Library alone. */
export const filesLinkPurpose = (app: LibraryObjectApp): string => `files:${app}`;

/**
 * For a box not on `CODEFOX_SUITE`: the product reads `LIBRARY_FILES_SECRET`, Library `FILES_SECRET_<APP>`. Set,
 * either wins over the derived secret.
 */
export const LIBRARY_FILES_SECRET_KEY = "LIBRARY_FILES_SECRET";
export const libraryFilesSecretKey = (app: LibraryObjectApp): string => `FILES_SECRET_${app.toUpperCase()}`;
