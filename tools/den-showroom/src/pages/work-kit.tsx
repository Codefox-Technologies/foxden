import { useEffect, useRef } from "react";
import { BackgroundStatus, failWork, finishWork, startWork, updateWork, useBackgroundWork, workNotifications, type WorkItem } from "@brand/react/BackgroundWork";
import { Button } from "@brand/react/controls";
import { TopBar } from "@brand/react/Frame";
import { NotificationPanel } from "@brand/react/Notifications";
import { toast } from "@brand/react/Toaster";
import { InUse, Page, Section, Specimen } from "../kit";
import type { PageProps } from "./index";

const at = Date.UTC(2026, 10, 3, 9, 40);
const running = (id: string, label: string, done?: number, total?: number): WorkItem => ({ id, label, state: "running", startedAt: at, done, total });
const SPECIMENS: { caption: string; work: WorkItem[] }[] = [
  { caption: "Nothing running: it draws nothing", work: [] },
  { caption: "One piece, with its progress", work: [running("import", "The Sales import", 3, 12)] },
  { caption: "One piece that cannot count yet", work: [running("transcript", "The call's transcript")] },
  { caption: "Several at once", work: [running("import", "The Sales import", 3, 12), running("render", "The PDF of Mutual NDA")] },
  { caption: "A failure, until it is cleared", work: [{ id: "sync", label: "The git sync", state: "failed", startedAt: at, endedAt: at + 60_000, detail: "The repository refused the key. Ask whoever runs this instance to renew it." }] },
];

/** Runs the shared store the way a product does: start, count, then finish or fail. */
function useDemo() {
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const later = (ms: number, run: () => void) => timers.current.push(setTimeout(run, ms));
  return {
    importSales() {
      startWork("demo-import", "The Sales import", { total: 12, href: "#/work-kit" });
      for (let done = 1; done <= 12; done++) later(done * 350, () => updateWork("demo-import", { done }));
      later(13 * 350, () => finishWork("demo-import", { detail: "264 pages from git" }));
    },
    renderPdf() {
      startWork("demo-render", "The PDF of Mutual NDA");
      later(1_800, () => failWork("demo-render", "The renderer is not answering. Try again in a minute.", { retry: () => toast("The PDF of Mutual NDA started again.") }));
    },
  };
}

export function WorkKitPage(_: PageProps) {
  const demo = useDemo();
  const work = useBackgroundWork();
  return <Page title="Background work" lede="Work that outlives the click, an import, a sync, a render, an agent's session, in one quiet place in the top bar, with its end or failure in the bell.">
    <InUse>
      <Section title="An import and a render" lede="Start them: the top bar says what is running and how far it has got, the panel behind it lists every piece, and each end arrives in the bell. A failure stays until it is read.">
        <Specimen wide caption="Vulpes, the Sales space">
          <div style={{ display: "grid", gap: 16 }}>
            <TopBar crumbs={[{ label: "Spaces", href: "#/work-kit" }, { label: "Sales" }]} sync={<BackgroundStatus />} />
            <div className="sr-row"><Button onClick={demo.importSales}>Import Sales from git</Button><Button onClick={demo.renderPdf}>Render the PDF</Button></div>
            <div className="sr-panel-fit"><NotificationPanel items={workNotifications(work)} onOpen={() => {}} emptyHint="Imports, renders and syncs land here when they end." /></div>
          </div>
        </Specimen>
      </Section>
    </InUse>
    <Section title="BackgroundStatus" lede="The top bar's one place for background work, in the sync state's quiet register: nothing while nothing runs, one line while something does, and a failure until it is cleared. Press it for the panel.">
      <div className="sr-grid">{SPECIMENS.map(specimen => <Specimen key={specimen.caption} caption={specimen.caption}>
        <TopBar crumbs={[{ label: "Sales" }]} sync={<BackgroundStatus work={specimen.work} onDismiss={() => {}} />} />
      </Specimen>)}</div>
    </Section>
  </Page>;
}
