import * as pkijs from "pkijs";

/**
 * pkijs engine init, shared by every module doing pkijs crypto
 * (signer.ts, tsa.ts, the test mock TSA). Import for its side effect
 * before any pkijs sign/verify call.
 */
pkijs.setEngine("node", new pkijs.CryptoEngine({ name: "node", crypto: globalThis.crypto }));
