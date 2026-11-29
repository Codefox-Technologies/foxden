import "reflect-metadata"; // @peculiar/x509 (tsyringe) needs a Reflect polyfill loaded first
import { createSign, createVerify, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as x509 from "@peculiar/x509";
import { afterAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { sealCertificates } from "@/lib/db/schema";
import {
  ensureSealCertificate,
  importSealCertificateP12,
  InvalidP12Error,
  listSealCertificates,
} from "./certs";

const fixture = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));

describe("seal certificate bootstrap", () => {
  it("generates once, with the spec CN and 10y validity", async () => {
    const a = await ensureSealCertificate(db);
    const b = await ensureSealCertificate(db);
    expect(b.id).toBe(a.id);
    const cert = new X509Certificate(a.certificatePem);
    expect(cert.subject).toContain("via Corsac Sign");
    const years =
      (new Date(cert.validTo).getTime() - new Date(cert.validFrom).getTime()) / 31557600000;
    expect(years).toBeGreaterThan(9.9);
    expect((await listSealCertificates(db)).length).toBe(1);
    expect(a.privateKeyPem).toContain("PRIVATE KEY"); // decrypted on read
  });

  it("concurrent first calls resolve to one row", async () => {
    await db.delete(sealCertificates); // reset to a true first boot
    const [a, b] = await Promise.all([ensureSealCertificate(db), ensureSealCertificate(db)]);
    expect(b.id).toBe(a.id);
    expect(b.fingerprintSha256).toBe(a.fingerprintSha256);
    expect((await listSealCertificates(db)).length).toBe(1);
  });

  // Runs after the reset above, so the parsed cert is always one generated
  // by the current code — not a leftover row from an earlier run.
  it("marks the KeyUsage extension critical", async () => {
    const { certificatePem } = await ensureSealCertificate(db);
    const cert = new x509.X509Certificate(certificatePem);
    const ext = cert.getExtension(x509.KeyUsagesExtension);
    expect(ext?.critical).toBe(true);
  });
});

describe("BYO P12 import", () => {
  // Leave a true first boot behind: later files call ensureSealCertificate
  // and must not inherit this file's imported identity.
  afterAll(async () => {
    await db.delete(sealCertificates);
  });

  it("rotates the active certificate and keeps the retired one verifiable", async () => {
    await db.delete(sealCertificates);
    const generated = await ensureSealCertificate(db);

    const imported = await importSealCertificateP12(db, fixture("byo-test.p12"), "corsac-test");
    expect(imported.source).toBe("byo_p12");
    expect(imported.activeTo).toBeNull();
    expect(imported.fingerprintSha256).not.toBe(generated.fingerprintSha256);

    // Both rows survive — historical artifacts sealed under the generated
    // cert still resolve their signer through listSealCertificates.
    const all = await listSealCertificates(db);
    expect(all.map((r) => r.id)).toEqual([generated.id, imported.id]);
    const retired = all[0]!;
    expect(retired.certificatePem).toBe(generated.certificatePem);
    expect(retired.activeTo).toBeInstanceOf(Date);
    // No gap and no overlap: the old row closes exactly where the new opens.
    expect(retired.activeTo!.getTime()).toBe(imported.activeFrom.getTime());

    // The instance now seals as the imported identity, key intact.
    const active = await ensureSealCertificate(db);
    expect(active.id).toBe(imported.id);
    expect(new X509Certificate(active.certificatePem).subject).toContain("Corsac BYO Test");
    const sig = createSign("sha256").update("seal me").sign(active.privateKeyPem);
    expect(
      createVerify("sha256")
        .update("seal me")
        .verify(new X509Certificate(active.certificatePem).publicKey, sig),
    ).toBe(true);
  });

  it("rejects a wrong passphrase without touching the active certificate", async () => {
    const before = await ensureSealCertificate(db);
    await expect(
      importSealCertificateP12(db, fixture("byo-test.p12"), "wrong-passphrase"),
    ).rejects.toBeInstanceOf(InvalidP12Error);
    expect((await ensureSealCertificate(db)).id).toBe(before.id);
  });

  it("rejects a certificate whose KeyUsage permits no signing", async () => {
    const before = await ensureSealCertificate(db);
    await expect(
      importSealCertificateP12(db, fixture("byo-nosign.p12"), "corsac-test"),
    ).rejects.toBeInstanceOf(InvalidP12Error);
    expect((await ensureSealCertificate(db)).id).toBe(before.id);
    expect(await listSealCertificates(db)).toHaveLength(2); // no third row
  });

  // The KeyUsage on this fixture permits signing, so only the key-algorithm
  // gate can refuse it — an EC key would import, rotate, and then fail every
  // seal, because the CAdES signer imports RSASSA-PKCS1-v1_5 keys only.
  it("rejects a P12 whose private key is not RSA", async () => {
    const before = await ensureSealCertificate(db);
    await expect(
      importSealCertificateP12(db, fixture("byo-ec.p12"), "corsac-test"),
    ).rejects.toBeInstanceOf(InvalidP12Error);
    expect((await ensureSealCertificate(db)).id).toBe(before.id); // no rotation
    expect(await listSealCertificates(db)).toHaveLength(2); // no third row
  });

  it("rejects a certificate that is already installed, rolling the rotation back", async () => {
    const before = await ensureSealCertificate(db);
    await expect(
      importSealCertificateP12(db, fixture("byo-test.p12"), "corsac-test"),
    ).rejects.toBeInstanceOf(InvalidP12Error);
    expect(await listSealCertificates(db)).toHaveLength(2);
    // The failed insert must not leave the instance with no active cert.
    expect((await ensureSealCertificate(db)).id).toBe(before.id);
  });
});

// Product owner: the self-made certificate follows the company's name; an imported one never moves.
describe("renewal on a company rename", () => {
  afterAll(async () => {
    await db.delete(sealCertificates);
  });

  const cn = (pem: string) => new x509.X509Certificate(pem).subjectName.getField("CN")[0];

  it("renews a self-made certificate with the new name and retires the old one, as a rotation does", async () => {
    await db.delete(sealCertificates);
    const before = await ensureSealCertificate(db, "Lane Corsac Old Name");
    expect(cn(before.certificatePem)).toBe("Lane Corsac Old Name via Corsac Sign");
    // The same name, or a name not known yet (Admin connected and not answered), renews nothing.
    expect((await ensureSealCertificate(db, "Lane Corsac Old Name")).id).toBe(before.id);
    expect((await ensureSealCertificate(db, null)).id).toBe(before.id);

    const after = await ensureSealCertificate(db, "Lane Corsac New Name");
    expect(after.id).not.toBe(before.id);
    expect(cn(after.certificatePem)).toBe("Lane Corsac New Name via Corsac Sign");
    expect(after.privateKeyPem).toContain("PRIVATE KEY");
    expect((await ensureSealCertificate(db, "Lane Corsac New Name")).id).toBe(after.id);

    // The old one is kept, closed where the new one opens: documents sealed under it keep verifying.
    const [retired, active] = await listSealCertificates(db);
    expect(retired!.id).toBe(before.id);
    expect(retired!.certificatePem).toBe(before.certificatePem);
    expect(retired!.activeTo!.getTime()).toBe(active!.activeFrom.getTime());
    expect(active!).toMatchObject({ id: after.id, source: "generated", activeTo: null });
  });

  it("never touches an imported P12", async () => {
    const imported = await importSealCertificateP12(db, fixture("byo-test.p12"), "corsac-test");
    expect((await ensureSealCertificate(db, "Lane Corsac Third Name")).id).toBe(imported.id);
    expect((await listSealCertificates(db)).filter((r) => r.activeTo === null).map((r) => r.id)).toEqual([imported.id]);
  });

  it("concurrent calls after a rename make one new certificate", async () => {
    await db.delete(sealCertificates);
    await ensureSealCertificate(db, "Lane Corsac Race A");
    const [a, b] = await Promise.all([ensureSealCertificate(db, "Lane Corsac Race B"), ensureSealCertificate(db, "Lane Corsac Race B")]);
    expect(b.id).toBe(a.id);
    expect(await listSealCertificates(db)).toHaveLength(2);
  });
});
