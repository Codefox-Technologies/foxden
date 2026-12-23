import { productObjectStore } from "@codefox/shared/storage/product.ts";
import { env } from "@/lib/config/env";

export interface ObjectStore {
  put(key: string, bytes: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

function storeFor(dir: () => string, environment: () => Record<string, string | undefined>): ObjectStore {
  const store = productObjectStore("sechura", { dir, env: environment });
  return { put: store.putObject, get: store.getObject, delete: store.deleteObject };
}

const g = globalThis as unknown as { __workObjectStore?: ObjectStore };

export function objectStore(): ObjectStore {
  return (g.__workObjectStore ??= storeFor(() => env().STORAGE_DIR, () => process.env));
}
