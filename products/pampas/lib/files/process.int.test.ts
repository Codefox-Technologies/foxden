import { beforeEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { resetDb } from "@/lib/test/db";
import { sql } from "@/lib/db/client";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { getObject, objectExists, putObject } from "@/lib/storage";
import { commitProcessed, processImage } from "@/lib/files/process";

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [{ id: "cv", key: "cv", type: "file_upload", label: "CV", pageId: "p1" }],
  screens: { thankYou: { title: "Thanks" } },
};

async function setup(): Promise<string> {
  const { formId } = await importDefinition(def, { key: "pr", name: "Process", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  const d = await createDraft({ formKey: "pr", hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  return d.responseId;
}

/**
 * A 64x32 JPEG carrying EXIF (artist/copyright + a GPS IFD) and EXIF
 * orientation 6 (90° rotation). The GPS data rides inside the one EXIF
 * blob, so `exif: undefined` on the output proves GPS is gone too.
 * Non-square on purpose: baking orientation 6 must swap the dimensions,
 * which a square fixture could never show.
 */
async function exifJpeg(): Promise<Buffer> {
  const raw = await sharp({ create: { width: 64, height: 32, channels: 3, background: { r: 200, g: 100, b: 50 } } })
    .jpeg()
    .toBuffer();
  return sharp(raw)
    .jpeg()
    .withMetadata({ orientation: 6 })
    // sharp's Exif API only takes IFD0..IFD3 — GPS tags written into IFD0
    // are still real EXIF GPS tags (verified: they grow the EXIF blob).
    .withExifMerge({
      IFD0: { Artist: "someone", Copyright: "test", GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "0/1 7/1 0/1" },
    })
    .toBuffer();
}

async function insertFile(id: string, responseId: string, storageKey: string, name: string, size: number, declared: string, sniffed: string | null): Promise<void> {
  await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime, sniffed_mime)
            VALUES (${id}, ${responseId}, 'cv', ${storageKey}, ${name}, ${size}, ${declared}, ${sniffed})`;
}

const fileRow = async (id: string) =>
  (await sql`SELECT storage_key, size, sniffed_mime, processed_at, purged_at FROM files WHERE id = ${id}`)[0];

describe("file.process image re-encode", () => {
  beforeEach(resetDb);

  it("re-encodes to a new key, bakes orientation, strips EXIF/GPS, and is a no-op on the second run", async () => {
    const responseId = await setup();
    const fixture = await exifJpeg();
    // fixture sanity: the metadata we must destroy is really there
    const before = await sharp(fixture).metadata();
    expect(before.orientation).toBe(6);
    expect(before.exif?.length).toBeGreaterThan(0);

    const key = `files/${responseId}/ups_procfixture01`;
    await putObject(key, fixture);
    await insertFile("fil_procimg0000001", responseId, key, "photo.jpg", fixture.length, "image/jpeg", "image/jpeg");

    const now = new Date("2026-08-22T12:00:00Z");
    await processImage("fil_procimg0000001", now);

    const f = await fileRow("fil_procimg0000001");
    expect(f.storage_key).toBe(`${key}-p`);
    expect(new Date(f.processed_at).getTime()).toBe(now.getTime());
    expect(f.sniffed_mime).toBe("image/jpeg");
    expect(await objectExists(key)).toBe(false); // old key gone
    const out = await getObject(`${key}-p`);
    expect(Number(f.size)).toBe(out.length);

    const meta = await sharp(out).metadata();
    expect(meta.exif).toBeUndefined(); // EXIF blob (incl. GPS IFD) did not survive
    expect(meta.orientation).toBeUndefined();
    expect([meta.width, meta.height]).toEqual([32, 64]); // orientation 6 baked: dimensions swapped

    // second run: already processed -> touches nothing
    await processImage("fil_procimg0000001", new Date("2026-08-23T12:00:00Z"));
    const again = await fileRow("fil_procimg0000001");
    expect(again.storage_key).toBe(`${key}-p`);
    expect(new Date(again.processed_at).getTime()).toBe(now.getTime());
    expect(await objectExists(`${key}-p`)).toBe(true);
  });

  it("re-encodes a HEIC-marked row to JPEG and updates sniffedMime", async () => {
    const responseId = await setup();
    // PNG bytes under a HEIC-sniffed row: the ROW's mime must pick the output
    // encoder (heic -> jpeg), not the decoded format (png -> png would betray it).
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer();
    const key = `files/${responseId}/ups_procfixture02`;
    await putObject(key, png);
    await insertFile("fil_procheic000001", responseId, key, "photo.heic", png.length, "image/heic", "image/heic");

    await processImage("fil_procheic000001");

    const f = await fileRow("fil_procheic000001");
    expect(f.storage_key).toBe(`${key}-p`);
    expect(f.sniffed_mime).toBe("image/jpeg");
    expect(f.processed_at).not.toBeNull();
    expect((await sharp(await getObject(`${key}-p`)).metadata()).format).toBe("jpeg");
    expect(await objectExists(key)).toBe(false);
  });

  it("leaves a non-image row untouched", async () => {
    const responseId = await setup();
    const pdf = Buffer.from("%PDF-1.4 not really a pdf");
    const key = `files/${responseId}/ups_procfixture03`;
    await putObject(key, pdf);
    await insertFile("fil_procpdf0000001", responseId, key, "cv.pdf", pdf.length, "application/pdf", "application/pdf");

    await processImage("fil_procpdf0000001");

    const f = await fileRow("fil_procpdf0000001");
    expect(f.storage_key).toBe(key);
    expect(f.processed_at).toBeNull();
    expect(await getObject(key)).toEqual(pdf); // bytes untouched
  });

  it("commit loses to a purge that landed mid-encode: row untouched, -p backed out, old key kept", async () => {
    // The guard at the top of processImage is up to 30 s stale by commit
    // time; a retention purge in that window must win. Simulate the lost
    // race at the commit step: row already purged, -p bytes already written.
    const responseId = await setup();
    const key = `files/${responseId}/ups_procfixture05`;
    await putObject(key, Buffer.from("original"));
    await putObject(`${key}-p`, Buffer.from("re-encoded"));
    await insertFile("fil_procrace00001", responseId, key, "late.jpg", 8, "image/jpeg", "image/jpeg");
    await sql`UPDATE files SET purged_at = now() WHERE id = 'fil_procrace00001'`;

    expect(await commitProcessed("fil_procrace00001", `${key}-p`, 10, "image/jpeg", new Date())).toBe(false);

    const f = await fileRow("fil_procrace00001");
    expect(f.storage_key).toBe(key); // never flipped to fresh bytes on a purged row
    expect(f.processed_at).toBeNull();
    expect(await objectExists(`${key}-p`)).toBe(false); // fresh bytes must not outlive the purge
    expect(await objectExists(key)).toBe(true); // the purge sweep owns the old object, not us
  });

  it("commit loses to a racing attempt that already committed: the live -p object stays", async () => {
    // A timed-out attempt's zombie body and the retry write the SAME -p key;
    // whichever commits second must NOT back the live object out.
    const responseId = await setup();
    const key = `files/${responseId}/ups_procfixture06`;
    await putObject(`${key}-p`, Buffer.from("live bytes"));
    await insertFile("fil_procrace00002", responseId, `${key}-p`, "won.jpg", 10, "image/jpeg", "image/jpeg");
    await sql`UPDATE files SET processed_at = now() WHERE id = 'fil_procrace00002'`;

    expect(await commitProcessed("fil_procrace00002", `${key}-p`, 10, "image/jpeg", new Date())).toBe(false);
    expect(await objectExists(`${key}-p`)).toBe(true); // the row points at these bytes
  });

  it("no-ops on a missing row and on a purged row", async () => {
    const responseId = await setup();
    await expect(processImage("fil_doesnotexist01")).resolves.toBeUndefined();

    // purged: object already deleted -- the guard must return before any storage read
    const key = `files/${responseId}/ups_procfixture04`;
    await insertFile("fil_procpurged0001", responseId, key, "gone.jpg", 10, "image/jpeg", "image/jpeg");
    await sql`UPDATE files SET purged_at = now() WHERE id = 'fil_procpurged0001'`;
    await expect(processImage("fil_procpurged0001")).resolves.toBeUndefined();
    const f = await fileRow("fil_procpurged0001");
    expect(f.storage_key).toBe(key);
    expect(f.processed_at).toBeNull();
  });
});
