import * as pkijs from "pkijs";

/** Import for its side effect before any pkijs sign or verify call. */
// pkijs 3.4 types its engine against an older DOM SubtleCrypto than TypeScript 7's. At runtime it is Node's
// WebCrypto either way.
pkijs.setEngine("node", new pkijs.CryptoEngine({ name: "node", crypto: globalThis.crypto }) as unknown as pkijs.ICryptoEngine);
