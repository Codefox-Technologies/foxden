/**
 * The old data room's rooms as a person makes them here before the import: for each
 * old room in the map, a client space, the pages its build showed (each doc with its sections' headings,
 * the home as an artifact with the pitch's chapters as sections, the deck's open and locked PDFs), a room
 * with every item published, and each item given the old room's address, old addresses, gate and download,
 * through the same calls the room's screens make. Used by lib/import/data-room.int.test.ts and the
 * rehearsal against a copy of production.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { getDb } from "@/lib/db/client";
import type { DataRoomMap } from "@/lib/import/data-room";
import { addItem, updateItem } from "@/lib/rooms/items";
import { createRoom } from "@/lib/rooms/rooms";
import { seedArtifact } from "@/lib/test/artifacts";
import { asBefore0096, pdfPage, writeDoc } from "@/lib/test/rooms";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";

export const FIXTURE_DIR = path.join(process.cwd(), "lib/import/fixtures/data-room");
/** The fixture's own import map, made up as its build is. */
export const MAP_PATH = path.join(FIXTURE_DIR, "map.json");

interface FixtureDoc {
  slug: string;
  title: string;
  summary: string;
  sections: Array<{ id: string; title: string }>;
}
interface FixtureBuild {
  pitch: { chapters: Array<{ id: string; nav?: string }>; library?: { nav?: string } };
  current: { docs: FixtureDoc[]; rooms: Array<{ id: string; prospect: string }> };
}

export const fixtureBuild = (): FixtureBuild => JSON.parse(readFileSync(path.join(FIXTURE_DIR, "build.json"), "utf8"));

export interface DataRoomWorld {
  org: Org;
  owner: Awaited<ReturnType<typeof seedPerson>>;
  /** Old room id to the room made for it here. */
  rooms: Record<string, string>;
  /** Per old room, each item's address to its id (the home as `_home`). */
  items: Record<string, Record<string, string>>;
}

/** A doc's text with a heading for each section the old room split it into (its intro is what comes first). */
const docText = (d: FixtureDoc) => [`${d.title}: introduction.`, ...d.sections.filter((s) => s.id !== "intro").map((s) => `## ${s.title}\n\n${d.title}: ${s.title}.`)].join("\n\n");

/** The home as an artifact: the pitch's chapters as its sections, the reader's first name filled at view. */
const homeHtml = (b: FixtureBuild, prospect: string) =>
  `<!doctype html><html><body>${[...b.pitch.chapters.map((c) => [c.id, c.nav ?? c.id]), ["library", b.pitch.library?.nav ?? "Library"]]
    .map(([id, nav], i) => `<section data-section="${id}" id="${id}">${i === 0 ? `<h1>Prepared for <span data-reader-field="first_name">you</span> at ${prospect}</h1>` : `<h2>${nav}</h2>`}<p>${nav}.</p></section>`)
    .join("")}</body></html>`;

export async function seedDataRoomWorld(map: DataRoomMap): Promise<DataRoomWorld> {
  const db = getDb();
  const b = fixtureBuild();
  const org = await seedOrg();
  const owner = await seedPerson(org, { role: "admin", name: "Ada Founder" });
  const world: DataRoomWorld = { org, owner, rooms: {}, items: {} };
  for (const [old, want] of Object.entries(map.rooms)) {
    const prospect = b.current.rooms.find((r) => r.id === old)?.prospect ?? old;
    const space = await seedSpace(org, { kind: "client", name: prospect, visibility: "private", members: [[owner.id, "manage"]] });
    const roomId = await asBefore0096(await createRoom(db, owner, { spaceId: space.id, preset: "deal", name: prospect, preparedFor: prospect }));
    const items: Record<string, string> = {};
    const home = (await seedArtifact(owner, space.id, { title: "Room home", html: homeHtml(b, prospect) })).pageId;
    items._home = await addItem(db, owner, roomId, { pageId: home, version: "latest", isHome: true, title: "Room home" });
    for (const slug of want.items) {
      const d = b.current.docs.find((x) => x.slug === slug)!;
      const page = await writeDoc(org, space.id, owner, d.title, docText(d));
      items[slug] = await addItem(db, owner, roomId, { pageId: page, version: "latest", title: d.title, summary: d.summary, gated: want.gated.includes(slug) });
    }
    for (const [key, d] of Object.entries(want.downloads)) {
      const open = await pdfPage(owner, space.id, "deck-open.pdf", [`${prospect}: the deck, open`, "Page two"]);
      const locked = await pdfPage(owner, space.id, "deck-locked.pdf", [`${prospect}: the deck, before the NDA`]);
      items[key] = await addItem(db, owner, roomId, { pageId: open, version: "latest", title: "The deck", gated: d.gated, lockedPageId: d.gated ? locked : null });
    }
    // Each item's addresses, as its settings set them.
    for (const [key, id] of Object.entries(items)) {
      const d = b.current.docs.find((x) => x.slug === key);
      const download = want.downloads[key];
      const aliases = Object.entries(map.moved).filter(([, to]) => (key === "_home" ? to === "" : to === key)).map(([from]) => from);
      await updateItem(db, owner, id, {
        title: key === "_home" ? "Room home" : (d?.title ?? "The deck"),
        summary: d?.summary ?? "",
        slug: key === "_home" ? "home" : download ? "deck" : key,
        aliases: aliases.join(" "),
        downloadAlias: download?.address ?? "",
        downloadName: download?.fileName ?? "",
        downloads: true,
        watermark: false,
        print: true,
        gated: download ? download.gated : want.gated.includes(key),
        isHome: key === "_home",
      });
    }
    world.rooms[old] = roomId;
    world.items[old] = items;
  }
  return world;
}
