import { useMemo, useState } from "react";
import { BlockCanvas, BlockOutline, type CanvasBlock } from "@brand/react/BlockCanvas";
import { PaletteItem } from "@brand/react/Builder";
import { Button } from "@brand/react/controls";
import { Segmented } from "@brand/react/Filter";
import { Workspace } from "@brand/react/Layouts";
import { BrowserWindow, PreviewFrame, type PreviewDevice } from "@brand/react/PreviewFrame";
import { CropFrame } from "@brand/react/CropFrame";
import { ImageGrid } from "@brand/react/ImageGrid";
import { LinkPreview } from "@brand/react/LinkPreview";
import { SearchPreview } from "@brand/react/SearchPreview";
import { Icon, type IconName } from "@brand/react/icons";
import { InUse, Page, Section, Specimen } from "../kit";
import type { PageProps } from "./index";

/** A stand-in document: a few kinds of block, and the page they render to. A product draws its own. */
type Kind = "heading" | "text" | "button" | "divider";
interface DemoBlock extends CanvasBlock { kind: Kind; words: string }
const KINDS: Record<Kind, { label: string; icon: IconName; words: string }> = {
  heading: { label: "Heading", icon: "heading-1", words: "Spring at Northwind Outdoor" },
  text: { label: "Text", icon: "text", words: "The new range is in: three tents, two stoves and the boots everyone asked about." },
  button: { label: "Button", icon: "mouse-pointer-click", words: "See the range" },
  divider: { label: "Divider", icon: "minus", words: "" },
};
let next = 10;
const block = (kind: Kind, words = KINDS[kind].words): DemoBlock => ({ id: `b${next++}`, kind, label: KINDS[kind].label, words });
const START: DemoBlock[] = [block("heading"), block("text"), block("button")];

/** Stand-in pictures, drawn inline so the showroom fetches nothing. */
const swatch = (fill: string, w: number, h: number) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${fill}"/></svg>`)}`;
const PICTURES = [
  { id: "tent", src: swatch("#2f7a6c", 640, 420), label: "tent-pitched.jpg", detail: "640 x 420" },
  { id: "stove", src: swatch("#a4604e", 400, 400), label: "two-burner-stove.png", detail: "400 x 400" },
  { id: "boots", src: swatch("#524ce3", 300, 480), label: "walking-boots.jpg", detail: "300 x 480" },
];

const escape = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
/** The stand-in's page: what a product's renderer would hand PreviewFrame. Literal colours, as a mail must carry. */
function pageOf(blocks: readonly DemoBlock[]): string {
  const body = blocks.map(b => b.kind === "heading" ? `<h1 style="margin:0 0 12px;font:700 26px/1.3 sans-serif">${escape(b.words)}</h1>`
    : b.kind === "text" ? `<p style="margin:0 0 16px;font:16px/1.6 sans-serif">${escape(b.words)}</p>`
    : b.kind === "button" ? `<p style="margin:0 0 16px"><a href="https://northwind.example/range" class="cta" style="display:inline-block;padding:12px 22px;border-radius:8px;background:#2f7a6c;color:#fff;font:600 16px sans-serif;text-decoration:none">${escape(b.words)}</a></p>`
    : `<hr style="border:0;border-top:1px solid #e6e1d8;margin:8px 0 24px">`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>Spring</title>
<style>body{margin:0;background:#faf8f5;color:#221f1a}.card{max-width:560px;margin:24px auto;padding:32px;background:#fff;border:1px solid #e6e1d8;border-radius:12px}
@media (prefers-color-scheme:dark){body{background:#11100e;color:#faf8f5}.card{background:#221f1a;border-color:#3a362f}}</style></head>
<body><div class="card">${body || "<p style=\"font:16px sans-serif\">Nothing yet.</p>"}</div></body></html>`;
}

/** What a block holds, drawn on the canvas as the page draws it. */
function Content({ b }: { b: DemoBlock }) {
  if (b.kind === "heading") return <h3 style={{ margin: 0 }}>{b.words}</h3>;
  if (b.kind === "text") return <p style={{ margin: 0 }}>{b.words}</p>;
  if (b.kind === "button") return <span className="fx-btn" data-variant="primary">{b.words}</span>;
  return <hr />;
}

function EmailBuilder() {
  const [blocks, setBlocks] = useState(START);
  const [selected, setSelected] = useState<string | null>(START[0]!.id);
  const [mode, setMode] = useState<"edit" | PreviewDevice | "dark">("edit");
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const html = useMemo(() => pageOf(blocks), [blocks]);
  const add = (kind: Kind, at = insertAt ?? blocks.length) => {
    const made = block(kind);
    setBlocks(list => [...list.slice(0, at), made, ...list.slice(at)]);
    setSelected(made.id);
    setInsertAt(null);
  };
  return <div style={{ display: "grid", gap: 12 }}>
    <Segmented label="View" value={mode} onValueChange={value => setMode(value as typeof mode)} options={[{ value: "edit", label: "Edit" }, { value: "desktop", label: "Desktop" }, { value: "phone", label: "Phone" }, { value: "dark", label: "Dark" }]} />
    <div style={{ height: 620 }}>
      <Workspace fill startLabel="Blocks" endLabel="Block" canvasLabel="Email"
        start={<div style={{ display: "grid", gap: 6 }}>{(Object.keys(KINDS) as Kind[]).map(kind => <PaletteItem key={kind} label={KINDS[kind].label} icon={<Icon name={KINDS[kind].icon} />} hint={insertAt === null ? `Add a ${KINDS[kind].label.toLowerCase()} at the end` : `Add a ${KINDS[kind].label.toLowerCase()} at position ${insertAt + 1}`} onInsert={() => add(kind)} onDragStart={event => event.dataTransfer.setData("text/plain", kind)} />)}</div>}
        canvas={mode === "edit"
          ? <BlockCanvas label="Email" blocks={blocks} selected={selected} onSelect={setSelected} style={{ padding: 32 }}
              renderBlock={b => <Content b={b} />}
              onReorder={setBlocks}
              onDuplicate={b => setBlocks(list => { const at = list.findIndex(x => x.id === b.id); return [...list.slice(0, at + 1), block(b.kind, b.words), ...list.slice(at + 1)]; })}
              onRemove={b => setBlocks(list => list.filter(x => x.id !== b.id))}
              onInsert={setInsertAt}
              onDrop={(at, data) => { const kind = data.getData("text/plain") as Kind; if (kind in KINDS) add(kind, at); }}
              empty={<p>The email is empty. Add a block from the list, or drag one here.</p>} />
          : <PreviewFrame html={html} title="The email as a reader sees it" device={mode === "phone" ? "phone" : "desktop"} scheme={mode === "dark" ? "dark" : "light"} caption={mode === "dark" ? "Dark, as a phone set to dark shows it" : undefined} />}
        end={<p>{selected ? `${blocks.find(b => b.id === selected)?.label ?? "A block"} is selected. A product puts its settings here.` : "Select a block to change it."}</p>} />
    </div>
  </div>;
}

export function BlocksKitPage(_: PageProps) {
  const html = useMemo(() => pageOf(START), []);
  return <Page title="Blocks and previews" lede="Build a document from blocks a person can pick, edit in place, drag or move with the keyboard, duplicate and remove; then see it as its reader will, in a sandbox, on a desktop, on a phone and in the dark.">
    <InUse>
      <Section title="An email, built from blocks" lede="The palette inserts at the end, or at the point last pressed between two blocks; an item can be dragged onto the canvas too. Select a block, then Alt with the arrows moves it and Delete removes it. The views show the page the blocks render to, never a second drawing of it.">
        <Specimen wide caption="A newsletter"><EmailBuilder /></Specimen>
      </Section>
    </InUse>
    <Section title="BlockCanvas" lede="The frame around each block and the space between them: the product draws what a block holds and keeps the list. A block's controls show while it is pointed at, holds the keyboard or is chosen.">
      <Specimen caption="Three blocks, the second chosen">
        <BlockCanvas label="Email" blocks={START} selected={START[1]!.id} renderBlock={b => <Content b={b} />} onReorder={() => {}} onDuplicate={() => {}} onRemove={() => {}} onInsert={() => {}} />
      </Specimen>
      <Specimen caption="Empty, with its one way in">
        <BlockCanvas label="Email" blocks={[]} renderBlock={() => null} onInsert={() => {}} empty={<p>Nothing here yet.</p>} />
      </Specimen>
      <Specimen caption="The tagged frame: the chosen block's name on a tag, its controls inside">
        <BlockCanvas label="Page" frame="tagged" blocks={START} selected={START[0]!.id} renderBlock={b => <Content b={b} />} onReorder={() => {}} onDuplicate={() => {}} onRemove={() => {}} onInsert={() => {}} />
      </Specimen>
      <Specimen caption="A proposed block: the model's words in its place, Use it or Keep mine on its tag">
        <BlockCanvas label="Page" frame="tagged" blocks={START} selected={START[1]!.id}
          proposed={{ id: START[1]!.id, tag: "From the studio", actions: <><Button size="sm">Use it</Button><Button size="sm" variant="ghost">Keep mine</Button></> }}
          renderBlock={(b, state) => state.proposed ? <Content b={{ ...b, words: "Three tents, two stoves and the boots you asked for: the spring range is in the shop now." }} /> : <Content b={b} />}
          onReorder={() => {}} onDuplicate={() => {}} onRemove={() => {}} onInsert={() => {}} />
      </Specimen>
    </Section>
    <Section title="BlockOutline" lede="A builder's blocks as a list beside the canvas, in the canvas's order: a row each with its mark and name, the chosen one marked. Pressing a row chooses its block and the product brings it into view; moving blocks stays the canvas's.">
      <Specimen caption="On this page, the heading chosen">
        <div style={{ maxWidth: 228 }}><BlockOutline label="On this page" blocks={START.map(b => ({ id: b.id, label: b.kind === "heading" ? b.words : b.label, icon: <Icon name={KINDS[b.kind].icon} /> }))} selected={START[0]!.id} onSelect={() => {}} /></div>
      </Specimen>
    </Section>
    <Section title="BrowserWindow" lede="A page as it sits in a browser: a bar with three dots and the page's address, then the page on a card with the window's shadow. For a page builder's canvas, edited in place; a page seen read only is a PreviewFrame with an address, which draws the same bar.">
      <Specimen caption="A page builder's canvas">
        <BrowserWindow address={<><Icon name="globe" />northwind-outdoor.example/l/spring</>}><div style={{ padding: 32 }}><Content b={START[0]!} /><Content b={START[1]!} /></div></BrowserWindow>
      </Specimen>
      <Specimen caption="PreviewFrame with an address"><div style={{ height: 360 }}><PreviewFrame html={html} title="The page as a visitor sees it" address="northwind-outdoor.example/l/spring" /></div></Specimen>
    </Section>
    <Section title="PreviewFrame" lede="The rendered document in a frame that runs no script and follows no link: a desktop window, a phone 390 pixels wide, the dark scheme the document answers for itself, or a card's small still copy.">
      <div className="sr-grid">
        <Specimen caption="Desktop"><div style={{ height: 360 }}><PreviewFrame html={html} title="Desktop preview" /></div></Specimen>
        <Specimen caption="Phone, dark"><PreviewFrame html={html} title="Phone preview" device="phone" scheme="dark" /></Specimen>
        <Specimen caption="A card's thumbnail"><PreviewFrame html={html} title="Thumbnail" scale={0.4} height={220} /></Specimen>
      </div>
    </Section>
    <Section title="ImageGrid" lede="Pictures to choose from, each a tile that keeps the picture's shape, with its name and a line under it. The product decides what pressing one does: fill an image block, set a cover.">
      <Specimen caption="An upload library, one chosen">
        <ImageGrid label="Your pictures" selected="tent" onPick={() => {}} images={PICTURES} />
      </Specimen>
      <Specimen caption="With a picture idea first: its words where the picture would be, and Make it">
        <ImageGrid label="Your pictures" onPick={() => {}} images={PICTURES} ideas={[{ id: "hero", words: "A bright shop floor with tents pitched, morning light", action: <Button size="sm">Make it</Button> }]} />
      </Specimen>
    </Section>
    <Section title="CropFrame" lede="A frame of a fixed shape over a picture, to choose the part kept: dragged, moved with the arrow keys, sized with plus and minus or the slider. It says which part; the product cuts the picture on its server and keeps the original.">
      <Specimen caption="The shapes a social post takes">
        <CropFrame src={PICTURES[0]!.src} label="tent-pitched.jpg" width={640} height={420} onAreaChange={() => {}} shapes={[{ id: "square", label: "Square", ratio: 1 }, { id: "portrait", label: "4:5", ratio: 0.8 }, { id: "link", label: "1.91:1", ratio: 1.91 }, { id: "wide", label: "16:9", ratio: 16 / 9 }]} />
      </Specimen>
    </Section>
    <Section title="LinkPreview" lede="How a link unfurls where it is shared: its picture, its title, one line, and always the host it leads to. For a page's sharing settings and a post before it goes; it draws only, and the product says what the card holds.">
      <Specimen caption="With a picture"><LinkPreview title="Spring at Northwind Outdoor" description="Three tents, two stoves and the boots everyone asked about, in the shop from Saturday." image={PICTURES[0]!.src} host="northwind-outdoor.example" /></Specimen>
      <Specimen caption="Without one"><LinkPreview title="Join the newsletter" description="News from the shop, now and then." host="northwind-outdoor.example" /></Specimen>
    </Section>
    <Section title="SearchPreview" lede="How a page shows in search results: the site's name over its address as a trail, then its title and its description, each cut about where a result cuts them. For a page's or a post's search settings and its record; it draws only.">
      <Specimen caption="A post with its own title and line"><SearchPreview siteName="Northwind Outdoor" url="https://journal.northwind-outdoor.example/pitching-in-the-wind" title="How to pitch a tent in the wind" description="Which way to face the door, how deep the pegs go and the two guy lines that matter, from a weekend on the coast." /></Specimen>
      <Specimen caption="Too long, cut where a result cuts it"><SearchPreview siteName="Northwind Outdoor" url="https://northwind-outdoor.example/l/spring-range" title="The spring range at Northwind Outdoor: three tents, two stoves and the boots everyone asked about" description="Everything new for spring in one place: the tents we tested on the coast, the stoves we cooked on for a week, the boots that came back from the hills dry, and what each costs in the shop from Saturday." /></Specimen>
    </Section>
  </Page>;
}
