/**
 * Which products keep their file bytes in Library, and the link each one signs with. Dependency-free, so the
 * suite's link table (`env/suite.ts`) can name it without taking the wire's imports.
 */
import type { AppId } from "../contracts/events.ts";

/**
 * The products moved onto Library so far. `management` is Admin, for the
 * `codefox` gateway's files (`suite_files`). Cape, Arctic and Pulse join when they move: one entry
 * here, their keys in their manifest, env example and compose file, and Library's `FILES_SECRET_<APP>`. Library
 * itself writes its own store directly.
 */
export const LIBRARY_OBJECT_APPS = ["fennec", "corsac", "pampas", "communications", "management"] as const satisfies readonly AppId[];

export type LibraryObjectApp = (typeof LIBRARY_OBJECT_APPS)[number];

export const isLibraryObjectApp = (app: string): app is LibraryObjectApp =>
  (LIBRARY_OBJECT_APPS as readonly string[]).includes(app);

/** The link purpose for a product's files: one secret per product, shared with Library alone. */
export const filesLinkPurpose = (app: LibraryObjectApp): string => `files:${app}`;

/**
 * The hand-wired spellings, for a box not on `CODEFOX_SUITE`: the product reads `LIBRARY_FILES_SECRET`, Library
 * reads `FILES_SECRET_<APP>`. Set, either wins over the derived secret, as every link's legacy key does.
 */
export const LIBRARY_FILES_SECRET_KEY = "LIBRARY_FILES_SECRET";
export const libraryFilesSecretKey = (app: LibraryObjectApp): string => `FILES_SECRET_${app.toUpperCase()}`;
