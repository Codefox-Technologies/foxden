import { generateKeyPairSync } from "node:crypto";

// Redirect to a private environment file. Both the app and worker need the same pair.
const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
const point = Buffer.concat([Buffer.from([4]), Buffer.from(key.x, "base64url"), Buffer.from(key.y, "base64url")]);
console.log(`PUSH_VAPID_PUBLIC_KEY=${point.toString("base64url")}\nPUSH_VAPID_PRIVATE_KEY=${key.d}`);
