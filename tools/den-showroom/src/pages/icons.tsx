"use client";

import { useState } from "react";
import { GoogleMark, Icon, ICON_NAMES, MicrosoftMark, type IconName } from "@brand/react/icons";
import { ICON_CATEGORIES, filterIconNames } from "@brand/react/icon-catalogue";
import { Button } from "@brand/react/controls";
import { Field } from "@brand/react/Form";
import { SearchInput } from "@brand/react/inputs";
import { Count } from "@brand/react/Notice";
import { useCopy, copyLabel } from "@brand/react/copy";
import { Force, InUse, Page, Section, Specimen } from "../kit";
import type { PageProps } from "./index";

/** All glyphs are discoverable here; filtering never changes the icon catalogue. */
function IconTile({ name, copied, onCopy }: { name: IconName; copied: boolean; onCopy: () => void }) {
  return <li className="sr-icon-tile" data-icon-name={name}>
    <code className="sr-icon-name" title={name}>{name}</code>
    <div className="sr-icon-sizes">
      {[16, 14, 12].map(size => <span className="sr-icon-sample" key={size}>
        <Icon name={name} size={size} /><span>{size}px</span>
      </span>)}
    </div>
    <Button size="xs" aria-label={`Copy ${name} icon`} onClick={onCopy}>
      <Icon name={copied ? "check" : "copy"} />{copied ? "Copied" : "Copy JSX"}
    </Button>
  </li>;
}

export function IconsPage(_: PageProps) {
  const [query, setQuery] = useState("");
  const clipboard = useCopy();
  const groups = Object.entries(ICON_CATEGORIES).map(([category, names]) => ({ category, names: filterIconNames(names, query) }));
  const count = groups.reduce((total, group) => total + group.names.length, 0);
  return <Page title="Icons" lede={`${ICON_NAMES.length} glyphs on a 24-unit grid, with a 1.75 stroke in the current text colour. Use 16px in controls, 14px beside metadata and 12px in small chips.`}>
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
    <Section title="Find an icon" lede="Search a glyph name or a Lucide import name. Icons are decorative: give the control its accessible name. Sparkles belong only on an AI action, never as decoration or provenance.">
      <Field label="Search icons" hint="Try phone, signature or BarChart3.">
        <SearchInput value={query} onValueChange={setQuery} placeholder="Search the catalogue" />
      </Field>
      <p className="sr-icon-results" role="status">{count} of {ICON_NAMES.length} icons</p>
      <p className="sr-icon-results" role="status">{clipboard.status !== "idle" ? `${copyLabel(clipboard.status)}: ${clipboard.key}` : "Choose Copy JSX to copy an icon."}</p>
      {count === 0 && <p className="sr-icon-results">No icons match this search. Try a shorter name or clear the search.</p>}
    </Section>
    {groups.filter(group => group.names.length > 0).map(({ category, names }) => <Section key={category} title={category}>
      <ul className="sr-icon-gallery" aria-label={`${category} icons`}>
        {names.map(name => <IconTile key={name} name={name} copied={clipboard.key === name && clipboard.status === "copied"} onCopy={() => void clipboard.copy(`<Icon name="${name}" />`, name)} />)}
      </ul>
    </Section>)}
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
  </Page>;
}
