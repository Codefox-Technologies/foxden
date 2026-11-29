import { goToLetters } from "@brand/react/keys";
import { Help } from "@brand/react/Help";
import { everywhere } from "@brand/react/shortcuts";
import { Page, Section, Specimen } from "../kit";
import type { PageProps } from "./index";
import { PAGES } from "./pages-list";

export function shortcutsFor(mac: boolean) {
  return [everywhere(goToLetters(PAGES), { mac })];
}

export function HelpPage(_: PageProps) {
  const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);
  return (
    <Page
      title="Help"
      lede={'The "?" in every top bar, and the ? key, open a popover anchored to it: what this page shows (written only from what it shows), the shortcut sheet with the g keys read off the rail, and the docs. With no docs site set for the instance, Help says so. The showroom\'s own Help is in its top bar: press ? anywhere.'}
    >
      <Section title="Docs set, and docs not set" lede="The docs origin is an instance setting the product reads. Unset or not an http(s) URL, Help says so instead of drawing a dead link.">
        <div className="sr-pair">
          <Specimen caption="With a docs site">
            <div>
              <Help
                about={<p>This page shows the Help popover twice, once with a docs site set and once without.</p>}
                shortcuts={shortcutsFor(mac)}
                docs="https://docs.codefox.ai/"
              />
            </div>
          </Specimen>
          <Specimen caption="No docs site set">
            <div>
              <Help about={<p>This page shows the Help popover twice, once with a docs site set and once without.</p>} shortcuts={shortcutsFor(mac)} docs={null} />
            </div>
          </Specimen>
        </div>
      </Section>
    </Page>
  );
}
