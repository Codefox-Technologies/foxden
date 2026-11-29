/**
 * The one way a product gets its object store.
 *
 * - **Linked to Library** (its `files:<app>` link resolves: both on `CODEFOX_SUITE` with `CODEFOX_BOX_KEY`, or the
 *   secret wired by hand, and Library's origin known): every byte the product writes goes to Library, and its
 *   old local directory is only read, for files from before the switch.
 * - **Standalone** (no link): the local directory, exactly as before. A product still runs alone.
 *
 * Resolved on every call, from the env the product hands in, so a product needs no restart logic of its own and a
 * test can swap the env. A product never builds `createObjectStore` itself.
 */

import { suiteLink } from "../env/suite.ts";
import { createObjectStore, type ObjectStore } from "./index.ts";
import { filesLinkPurpose, type LibraryObjectApp } from "./library-apps.ts";
import { createLibraryObjectStore } from "./library.ts";

type Env = Record<string, string | undefined>;

export interface ProductObjectStoreOptions {
  /** The product's local directory: its standalone store, and where pre-Library files are read from. */
  dir: () => string;
  /** The product's environment, read on each call (`() => process.env` in a product). */
  env: () => Env;
  fetchImpl?: typeof fetch;
}

/** Where this product's bytes live right now, for its health page, Admin's Setup page and `foxden doctor`. */
export function objectStoreTarget(app: LibraryObjectApp, env: Env): { kind: "library"; origin: string } | { kind: "local" } {
  const link = suiteLink(filesLinkPurpose(app), app, env, "library");
  return link?.origin ? { kind: "library", origin: link.origin } : { kind: "local" };
}

export function productObjectStore(app: LibraryObjectApp, options: ProductObjectStoreOptions): ObjectStore {
  let cached: { signature: string; store: ObjectStore } | null = null;

  function current(): ObjectStore {
    const env = options.env();
    const dir = options.dir();
    const link = suiteLink(filesLinkPurpose(app), app, env, "library");
    const signature = link?.origin ? `library|${link.origin}|${link.secret}|${dir}` : `local|${dir}`;
    if (cached?.signature === signature) return cached.store;
    const local = createObjectStore(() => dir);
    const store =
      link?.origin
        ? createLibraryObjectStore({ app, origin: link.origin, secret: link.secret, legacy: local, fetchImpl: options.fetchImpl })
        : local;
    cached = { signature, store };
    return store;
  }

  return {
    putObject: (key, bytes) => current().putObject(key, bytes),
    getObject: (key) => current().getObject(key),
    deleteObject: (key) => current().deleteObject(key),
    objectExists: (key) => current().objectExists(key),
    getObjectStream: (key) => current().getObjectStream(key),
    objectSize: (key) => current().objectSize(key),
    readObjectHead: (key, bytes) => current().readObjectHead(key, bytes),
    assembleObject: (parts, dest) => current().assembleObject(parts, dest),
  };
}
