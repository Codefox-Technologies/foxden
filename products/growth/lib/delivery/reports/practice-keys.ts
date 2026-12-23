import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { practiceAllowed } from "../drivers/practice";

/**
 * Made once per process and never stored, so practice reports go through the real verification. Anywhere practice is
 * not allowed, nothing is signed or believed with them.
 */
export const PRACTICE_CERT_URL = "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-practice.pem";

let sns: { privateKey: KeyObject; publicPem: string } | null = null;
let sendgrid: { privateKey: KeyObject; publicDer: string } | null = null;

function snsKeys() {
  if (!sns) {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    sns = { privateKey, publicPem: publicKey.export({ type: "spki", format: "pem" }) as string };
  }
  return sns;
}

function sendgridKeys() {
  if (!sendgrid) {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    sendgrid = { privateKey, publicDer: (publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64") };
  }
  return sendgrid;
}

const allowed = () => {
  if (!practiceAllowed()) throw new Error("Practice reports need this server's test mailbox.");
};

export function practiceCertPem(): string {
  allowed();
  return snsKeys().publicPem;
}

export function practiceSnsSigner(): KeyObject {
  allowed();
  return snsKeys().privateKey;
}

/** The practice SendGrid key's public half, as SendGrid shows one (base64 DER), or null where practice is not allowed. */
export function practicePublicKey(): string | null {
  return practiceAllowed() ? sendgridKeys().publicDer : null;
}

export function practiceSendgridSigner(): KeyObject {
  allowed();
  return sendgridKeys().privateKey;
}
