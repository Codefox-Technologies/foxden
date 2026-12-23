import { useState } from "react";
import { FlowCap, FlowPath, type FlowNode } from "@brand/react/FlowPath";
import { Icon } from "@brand/react/icons";
import { Chip } from "@brand/react/controls";
import { InUse, Page, Section, Specimen } from "../kit";
import type { PageProps } from "./index";

/** A stand-in automation: an onboarding sequence that splits on whether the reader clicked. A product draws its own. */
const SERIES: FlowNode[] = [
  { id: "welcome", icon: "mail", title: "Send \"Welcome to Northwind\"", detail: "From Priya at Northwind Outdoor", aside: <><span>412 sent</span><span>38% opened, at least</span></> },
  { id: "two-days", icon: "hourglass", title: "Wait 2 days", aside: <span>23 waiting now</span> },
  { id: "guide", icon: "mail", title: "Send \"Pitching your first tent\"", aside: <span>389 sent</span> },
  {
    id: "clicked",
    icon: "split",
    title: "If they clicked in either email",
    aside: <><Chip tone="neutral">Yes 141</Chip><Chip tone="neutral">No 224</Chip></>,
    lanes: [
      { id: "clicked-yes", label: "Clicked", nodes: [] },
      { id: "clicked-no", label: "No click recorded", nodes: [{ id: "reminder", icon: "mail", title: "Send \"In case you missed it\"", aside: <span>224 sent</span> }] },
    ],
  },
];

/** The same series in the canvas look: cards and pills joined by arrows, its split's lanes under their tags, each ending. */
const CANVAS: FlowNode[] = [
  { id: "welcome", icon: "mail", markTone: "accent", kicker: "Email 1", title: "Welcome to Northwind", body: <span>412 sent, 38% opened, at least</span> },
  { id: "two-days", icon: "hourglass", shape: "pill", title: "Wait 2 days", badge: <span>23 here</span> },
  { id: "guide", icon: "mail", markTone: "accent", kicker: "Email 2", title: "Pitching your first tent", body: <span>389 sent</span> },
  {
    id: "clicked",
    icon: "split",
    shape: "pill",
    title: "Clicked in either email?",
    lanes: [
      { id: "clicked-yes", label: "Clicked", tag: <><Icon name="check" />Clicked 141</>, nodes: [], foot: <span>Finished</span> },
      { id: "clicked-no", label: "No click recorded", tag: <><Icon name="x" />No click recorded 224</>, nodes: [{ id: "reminder", icon: "mail", markTone: "accent", kicker: "Email 3", title: "In case you missed it" }], foot: <span>Finished</span> },
    ],
  },
];

function CanvasSeries() {
  const [selected, setSelected] = useState<string | null>("welcome");
  return <div style={{ overflow: "auto", padding: "var(--fx-space-6)", background: "var(--fx-surface-2)", borderRadius: "var(--fx-radius-lg)" }}>
    <FlowPath label="Onboarding series, on a canvas" look="canvas" nodes={CANVAS} selected={selected} onSelect={setSelected}
      start={<FlowCap icon="zap" markTone="ink" kicker="Starts when" title="Someone subscribes" badge="412 since 2 Oct" selected={selected === "start"} onSelect={() => setSelected("start")} />} />
  </div>;
}

function EditableSeries() {
  const [nodes, setNodes] = useState<FlowNode[]>(SERIES.map((n) => ({ ...n, aside: undefined })));
  const [selected, setSelected] = useState<string | null>("guide");
  const [said, setSaid] = useState("Select a step, move it with Alt and the arrows, or add one.");
  const move = (id: string, by: -1 | 1) => {
    const at = nodes.findIndex((n) => n.id === id);
    if (at < 0) return setSaid("Steps in a lane move within it.");
    const next = [...nodes];
    const [taken] = next.splice(at, 1);
    next.splice(at + by, 0, taken!);
    setNodes(next);
    setSaid(`Moved ${String(taken!.title)}.`);
  };
  return <div style={{ display: "grid", gap: "var(--fx-space-3)" }}>
    <FlowPath label="Onboarding series" nodes={nodes} selected={selected} onSelect={setSelected} editable
      onInsert={({ laneId, index }) => setSaid(`Add a step ${laneId ? `in ${laneId}` : "on the main path"} at place ${index + 1}.`)}
      onMove={move} onRemove={(id) => { setNodes(nodes.filter((n) => n.id !== id)); setSaid("Removed. A product offers Undo here."); }} />
    <p role="status" style={{ margin: 0, color: "var(--fx-muted)" }}>{said}</p>
  </div>;
}

export function FlowKitPage(_: PageProps) {
  return <Page title="Flows" lede="A path of steps that can split into two lanes and join again below the split: an automation, a sequence, a decision with no loops. Read with its figures, edited by pointer or keyboard, or drawn small.">
    <Section title="FlowPath" lede="The steps on one line, each a card with its mark, its words and its figures beside it. A split draws its two lanes side by side from 720px of room and stacks them, each under its heading, below that. One tab stop: Up and Down follow the path into and out of lanes, Left and Right cross between lanes, Home and End reach its ends, Enter or Space chooses.">
      <Specimen caption="Read, with its figures" wide>
        <FlowPath label="Onboarding series" nodes={SERIES} start={<Chip tone="accent">Starts when someone subscribes</Chip>} finish={<p style={{ margin: 0, color: "var(--fx-muted)" }}>They leave at the end of the path.</p>} onSelect={() => {}} />
      </Specimen>
      <Specimen caption="Edited: insert points between steps, Alt with the arrows to move one, Delete to remove it" wide>
        <EditableSeries />
      </Specimen>
      <Specimen caption="The canvas look: centred cards and pills joined by arrows, a split's lanes side by side under their tags, each lane ending at its foot; FlowCap draws the start" wide>
        <CanvasSeries />
      </Specimen>
      <Specimen caption="Drawn small, as a choice's thumbnail">
        <FlowPath label="Onboarding series, small" nodes={SERIES} compact />
      </Specimen>
      <InUse>A product's journeys draw their path, their editor and their starters with it.</InUse>
    </Section>
  </Page>;
}
