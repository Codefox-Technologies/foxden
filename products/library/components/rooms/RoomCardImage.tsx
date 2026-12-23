import { DEN_BORDER, DEN_GROUND, DEN_INK, accentOf, markSvg, svgDataUri } from "@/packages/brand/react/suite-head";
import { VULPES_MARK } from "@/lib/brand/head";
import type { RoomCard } from "@/lib/rooms/card";

/**
 * Drawn for `next/og`'s `ImageResponse`, which lays out flexbox only: every box with more than one child
 * must say so. A change to the drawing bumps `CARD_DESIGN` (lib/rooms/card.ts), or a link already pasted
 * keeps its old picture.
 */
export function RoomCardImage({ card }: { card: RoomCard }) {
  const accent = accentOf("library", "v9");
  const room = card.thumb ? 48 : 64;
  const name = card.title.length > room ? `${card.title.slice(0, room - 2).trimEnd()}…` : card.title;
  const size = card.thumb ? (name.length <= 18 ? 72 : name.length <= 32 ? 56 : 46) : name.length <= 30 ? 72 : 56;
  const titles = card.named.map((t) => (t.length > 30 ? `${t.slice(0, 28).trimEnd()}…` : t)).join("  ·  ");
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", padding: 88, background: DEN_GROUND, color: DEN_INK, borderBottom: `14px solid ${accent.fill}` }}>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between", minWidth: 0 }}>
        <img src={svgDataUri(markSvg(VULPES_MARK))} width={150} height={150} alt="" />
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: size, fontWeight: 700, letterSpacing: -2, lineHeight: 1.1 }}>{name}</div>
          <div style={{ marginTop: 18, fontSize: 32, color: accent.ink, display: "flex" }}>{`Shared by ${card.from} · ${card.holds}`}</div>
          {titles ? <div style={{ marginTop: 10, fontSize: 26, opacity: 0.75, display: "block", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{titles}</div> : null}
          <div style={{ marginTop: 32, paddingTop: 22, borderTop: `2px solid ${DEN_BORDER}`, fontSize: 26, opacity: 0.7, display: "flex" }}>by Codefox</div>
        </div>
      </div>
      {card.thumb ? (
        <div style={{ display: "flex", alignItems: "center", marginLeft: 56 }}>
          <div
            style={{
              width: 300,
              height: 400,
              display: "flex",
              flexDirection: "column",
              padding: "26px 24px",
              background: "#ffffff",
              border: `2px solid ${DEN_BORDER}`,
              borderRadius: 10,
              boxShadow: "0 12px 28px rgba(0,0,0,0.12)",
              overflow: "hidden",
            }}
          >
            <div style={{ fontSize: 17, fontWeight: 700, lineHeight: 1.25, marginBottom: 12, display: "flex" }}>{card.thumb.title.length > 40 ? `${card.thumb.title.slice(0, 38)}…` : card.thumb.title}</div>
            {card.thumb.lines.map((line, i) =>
              line.heading ? (
                <div key={i} style={{ fontSize: 12, fontWeight: 700, lineHeight: 1.4, marginTop: i ? 8 : 0, marginBottom: 2, display: "flex" }}>
                  {line.text}
                </div>
              ) : (
                <div key={i} style={{ fontSize: 10, lineHeight: 1.55, opacity: 0.72, display: "flex" }}>
                  {line.text}
                </div>
              ),
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
