import { asc, eq } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { db } from "@/lib/db/client";
import { instanceFonts, type InstanceFont } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { deleteObject, putObject } from "@/lib/storage";
import { FONT_CATALOG } from "./catalog";

const FONT_WEIGHTS = [400, 500, 600, 700] as const;
const CSS_ORIGIN = "https://fonts.googleapis.com";
const FILE_ORIGIN = "https://fonts.gstatic.com";
const WOFF2_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const FONT_ID = /^fnt_[0-9A-Za-z]{16}$/;

export type FontServiceError = "font_unknown" | "font_fetch_failed";
export type FontRemoveError = "font_not_found" | "font_remove_failed";

function hasOrigin(value: string, origin: string): boolean {
  try {
    return new URL(value).origin === origin;
  } catch {
    return false;
  }
}

function responseStayedOnOrigin(response: Response, origin: string): boolean {
  return response.url === "" || hasOrigin(response.url, origin);
}

function urlsIn(value: string): string[] {
  const urls: string[] = [];
  const pattern = /url\(\s*(?:(['"])(.*?)\1|([^)'"\s]+))\s*\)/gi;
  for (const match of value.matchAll(pattern)) {
    const url = match[2] ?? match[3];
    if (url) urls.push(url);
  }
  return urls;
}

function weightUrls(css: string): Map<number, string> | null {
  const allUrls = urlsIn(css);
  if (allUrls.length === 0 || allUrls.some((url) => !hasOrigin(url, FILE_ORIGIN))) return null;

  const found = new Map<number, string>();
  for (const match of css.matchAll(/@font-face\s*{([^}]*)}/gi)) {
    const body = match[1];
    const style = /font-style\s*:\s*([^;]+)/i.exec(body)?.[1].trim().toLowerCase();
    const weight = Number(/font-weight\s*:\s*([^;]+)/i.exec(body)?.[1].trim());
    const src = /src\s*:\s*([^;]+)/i.exec(body)?.[1];
    const candidates = src ? urlsIn(src) : [];
    if (style === "normal" && FONT_WEIGHTS.includes(weight as (typeof FONT_WEIGHTS)[number]) && candidates.length > 0) {
      // Google orders unicode subsets with latin last. Keeping the last face for
      // a weight gives the instance the useful latin subset as its fixed v1 file.
      found.set(weight, candidates[candidates.length - 1]);
    }
  }
  return FONT_WEIGHTS.every((weight) => found.has(weight)) ? found : null;
}

async function fetchFontBytes(
  url: string,
  fetchImpl: typeof fetch,
): Promise<Buffer | null> {
  try {
    const response = await fetchImpl(url, { redirect: "error" });
    if (!response.ok || !responseStayedOnOrigin(response, FILE_ORIGIN)) return null;
    return Buffer.from(await response.arrayBuffer());
  } catch {
    return null;
  }
}

export async function installFont(
  catalogId: string,
  actorUserId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ family: string } | { error: FontServiceError }> {
  const catalogFont = FONT_CATALOG.find((font) => font.id === catalogId);
  if (!catalogFont || !hasOrigin(catalogFont.css2, CSS_ORIGIN)) return { error: "font_unknown" };

  const [existing] = await db
    .select()
    .from(instanceFonts)
    .where(eq(instanceFonts.family, catalogFont.family))
    .limit(1);
  if (existing) return { family: existing.family };

  try {
    const cssResponse = await fetchImpl(catalogFont.css2, {
      headers: { "user-agent": WOFF2_USER_AGENT },
      redirect: "error",
    });
    if (!cssResponse.ok || !responseStayedOnOrigin(cssResponse, CSS_ORIGIN)) {
      return { error: "font_fetch_failed" };
    }
    const urls = weightUrls(await cssResponse.text());
    if (!urls) return { error: "font_fetch_failed" };

    const downloads = await Promise.all(FONT_WEIGHTS.map(async (weight) => ({
      weight,
      bytes: await fetchFontBytes(urls.get(weight)!, fetchImpl),
    })));
    if (downloads.some(({ bytes }) => bytes === null)) return { error: "font_fetch_failed" };

    const id = newId("fnt");
    const files = FONT_WEIGHTS.map((weight) => ({
      weight,
      file: `fonts/${id}/${weight}.woff2`,
    }));
    const stored: string[] = [];
    try {
      for (const [index, file] of files.entries()) {
        await putObject(file.file, downloads[index].bytes!);
        stored.push(file.file);
      }
      await db.transaction(async (tx) => {
        const [installed] = await tx
          .insert(instanceFonts)
          .values({
            id,
            family: catalogFont.family,
            weights: [...FONT_WEIGHTS],
            files,
            license: "OFL",
            downloadedBy: actorUserId,
          })
          .onConflictDoUpdate({
            target: instanceFonts.family,
            set: {
              weights: [...FONT_WEIGHTS],
              files,
              license: "OFL",
              downloadedBy: actorUserId,
              downloadedAt: new Date(),
            },
          })
          .returning({ id: instanceFonts.id });
        await writeAudit(tx, {
          actor: { type: "user", id: actorUserId },
          action: "font.install",
          targetType: "instance_font",
          targetId: installed.id,
          meta: { family: catalogFont.family },
        });
      });
      return { family: catalogFont.family };
    } catch {
      await Promise.all(stored.map((key) => deleteObject(key).catch(() => undefined)));
      return { error: "font_fetch_failed" };
    }
  } catch {
    return { error: "font_fetch_failed" };
  }
}

export async function removeFont(
  id: string,
  actorUserId: string,
): Promise<{ family: string } | { error: FontRemoveError }> {
  if (!FONT_ID.test(id)) return { error: "font_not_found" };
  const [font] = await db.select().from(instanceFonts).where(eq(instanceFonts.id, id)).limit(1);
  if (!font) return { error: "font_not_found" };

  try {
    const removed = await db.transaction(async (tx) => {
      const rows = await tx
        .delete(instanceFonts)
        .where(eq(instanceFonts.id, id))
        .returning({ id: instanceFonts.id });
      if (rows.length === 0) return false;
      await writeAudit(tx, {
        actor: { type: "user", id: actorUserId },
        action: "font.remove",
        targetType: "instance_font",
        targetId: id,
        meta: { family: font.family },
      });
      return true;
    });
    if (!removed) return { error: "font_not_found" };
    await Promise.all(font.files.map(({ file }) => deleteObject(file)));
    return { family: font.family };
  } catch {
    return { error: "font_remove_failed" };
  }
}

export async function listFonts(): Promise<InstanceFont[]> {
  return db.select().from(instanceFonts).orderBy(asc(instanceFonts.family), asc(instanceFonts.id));
}

function cssString(value: string): string {
  return JSON.stringify(value.replace(/[\n\r\f]/g, " "));
}

export async function fontFaceCss(family: string): Promise<string | null> {
  const [font] = await db
    .select()
    .from(instanceFonts)
    .where(eq(instanceFonts.family, family))
    .limit(1);
  if (!font) return null;

  const files = [...font.files].sort((a, b) => a.weight - b.weight);
  return files.map(({ weight }) => `@font-face {
  font-family: ${cssString(font.family)};
  font-style: normal;
  font-weight: ${weight};
  font-display: swap;
  src: url(${cssString(`/api/public/fonts/${font.id}/${weight}.woff2`)}) format("woff2");
}`).join("\n");
}
