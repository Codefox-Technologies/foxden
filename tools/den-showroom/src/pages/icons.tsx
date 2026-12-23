"use client";

import { GoogleMark, Icon, MicrosoftMark } from "@brand/react/icons";
import { ServiceMark } from "@brand/react/ServiceMark";
import { SERVICE_MARKS, type ServiceMarkId } from "@brand/react/service-marks.data";
import { Button } from "@brand/react/controls";
import { Count } from "@brand/react/Notice";
import { useCopy, copyLabel } from "@brand/react/copy";
import { Force, InUse, Page, Section, Specimen } from "../kit";
import type { PageProps } from "./index";

export function IconsPage(_: PageProps) {
  const clipboard = useCopy();
  return <Page title="Icons" lede="Glyphs on a 24-unit grid, with a 1.75 stroke in the current text colour. Use 16px in controls, 14px beside metadata and 12px in small chips. Icons are decorative: give the control its accessible name. Sparkles belong only on an AI action, never as decoration or provenance.">
    <InUse>
      <Section title="Sales documents" lede="A Library toolbar where every action has its own glyph. Press an action to copy its icon.">
        <Specimen caption="Sales space actions" wide>
          <div className="sr-row">
            <Count value={21} />
            <span className="sr-icon-results">folders in Sales</span>
            <Button onClick={() => void clipboard.copy('<Icon name="upload" />', "upload")}><Icon name="upload" />Upload</Button>
            <Button onClick={() => void clipboard.copy('<Icon name="folder-plus" />', "folder-plus")}><Icon name="folder-plus" />New folder</Button>
            <Button onClick={() => void clipboard.copy('<Icon name="layout" />', "layout")}><Icon name="layout" />New artifact</Button>
            <Button variant="primary" onClick={() => void clipboard.copy('<Icon name="file-plus" />', "file-plus")}><Icon name="file-plus" />New page</Button>
          </div>
        </Specimen>
      </Section>
    </InUse>
    <p className="sr-icon-results" role="status">{clipboard.status !== "idle" ? `${copyLabel(clipboard.status)}: ${clipboard.key}` : "Press an action to copy its icon."}</p>
    <Section title="In controls" lede="The control owns hover, focus, pressed and disabled states. An icon inherits its colour.">
      <div className="sr-grid">
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Copy action: ${state}`}>
          <Force state={state}><Button onClick={() => void clipboard.copy('<Icon name="copy" />', "copy")}><Icon name="copy" />Copy icon</Button></Force>
        </Specimen>)}
        <Specimen caption="Disabled action"><Button disabled><Icon name="download" />Download recording</Button></Specimen>
        <Specimen caption="Narrow tile, long name">
          <ul className="sr-icon-gallery" style={{ width: "100%", maxWidth: 240 }} aria-label="Narrow icon specimen">
            <li className="sr-icon-tile"><code className="sr-icon-name" title="arrow-down-wide-narrow">arrow-down-wide-narrow</code><div className="sr-icon-sizes"><Icon name="arrow-down-wide-narrow" /></div></li>
          </ul>
        </Specimen>
      </div>
    </Section>
    <Section title="Provider marks" lede="Google's and Microsoft's own logos for a sign-in door. They keep the provider's colours, so they live outside the glyph set and never take currentColor; the button's words are its name.">
      <div className="sr-grid">
        <Specimen caption="Google door"><Button size="touch" leading={<GoogleMark />}>Continue with Google</Button></Specimen>
        <Specimen caption="Microsoft door"><Button size="touch" leading={<MicrosoftMark />}>Continue with Microsoft</Button></Specimen>
      </div>
    </Section>
    <Section title="Service marks" lede="Every other company's logo the suite draws, in its owner's shape and colours: social networks, mail services and tools. Beside the name wherever a screen names one; decorative, unless it stands alone with a label.">
      <ul className="sr-icon-gallery" aria-label="Service marks">
        {(Object.keys(SERVICE_MARKS) as ServiceMarkId[]).map(id => <li className="sr-icon-tile" key={id}>
          <code className="sr-icon-name" title={id}>{id}</code>
          <div className="sr-icon-sizes"><ServiceMark service={id} size={24} /><ServiceMark service={id} /><span>{SERVICE_MARKS[id].name}</span></div>
        </li>)}
      </ul>
    </Section>
  </Page>;
}
