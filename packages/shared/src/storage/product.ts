/**
 * The one way a product gets its object store; never build `createObjectStore` yourself. Linked to Library (its
 * `files:<app>` link and Library's origin resolve): every write goes there and the local directory is only read.
 * No link: the local directory. Resolved on every call.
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

/** For its health page, Admin's Setup page and `foxden doctor`. */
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
