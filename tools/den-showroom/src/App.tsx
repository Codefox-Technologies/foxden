import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import bylineDark from "@brand/assets/lockups/byline-dark.svg?url";
import { AppSwitcher, type SwitcherLink } from "@brand/react/AppSwitcher";
import { SuiteKeys } from "@brand/react/CommandPalette";
import { ConfirmProvider } from "@brand/react/Dialog";
import { Segmented } from "@brand/react/Filter";
import { TopBar } from "@brand/react/Frame";
import { Help } from "@brand/react/Help";
import { goToLetters, isMac } from "@brand/react/keys";
import { Rail, type RailGroup } from "@brand/react/Rail";
import { everywhere } from "@brand/react/shortcuts";
import { Toaster } from "@brand/react/Toaster";
import { Icon } from "@brand/react/icons";
import { Banner } from "@brand/react/Notice";
import { Link } from "@brand/react/Link";
import { Menu, MenuButton, MenuContent, MenuRadioGroup, MenuRadioItem } from "@brand/react/Popover";
import { componentNames } from "./documentation";
import type { AppId } from "../../../packages/shared/src/contracts/events";

import { PAGES, type PageDef } from "./pages";
import { PRODUCTS, markUrl } from "./products";
import { Sheets, landed } from "./sheets";
import { useWearing } from "./state";
import { navigate, usePathname } from "./stubs/next-navigation";
import { AcceptanceRoute } from "./acceptance";

/** Library pages by family in the rail; a page not listed takes its own group. */
const GROUPS: Record<string, string> = {
  "/icons": "Foundations", "/colour": "Foundations", "/motion": "Foundations", "/marks-kit": "Foundations",
  "/forms": "Forms", "/files-kit": "Forms", "/dates-kit": "Forms", "/controls-kit": "Forms", "/actions-kit": "Forms", "/choosing-kit": "Choosing",
  "/navigation": "Navigation", "/things-kit": "Navigation", "/feedback-kit": "Feedback", "/work-kit": "Feedback",
  "/table-kit": "Data", "/lists-kit": "Data", "/time-kit": "Data", "/conversation-kit": "Data", "/views-kit": "Data", "/instruments-kit": "Data", "/long-kit": "Data",
  "/frame-kit": "Frame", "/layouts-kit": "Frame", "/pages-kit": "Frame", "/writing-kit": "Forms", "/charts-kit": "Charts",
};
const GROUP_ORDER = ["Start here", "Canon", "Foundations", "Forms", "Choosing", "Navigation", "Feedback", "Data", "Frame", "Charts", "Canon reference", "Reference", "Acceptance"];
/** The v9 lab's reference pages, superseded by the Library: folded unless you are on one or searching. */
const REFERENCE = "Canon reference";

const mobileQuery = window.matchMedia("(max-width: 899px)");
const watchMobile = (listener: () => void) => {
  mobileQuery.addEventListener("change", listener);
  return () => mobileQuery.removeEventListener("change", listener);
};

export function App() {
  const pathname = usePathname();
  return pathname.startsWith('/acceptance/') ? <AcceptanceRoute pathname={pathname} /> : <ShowroomApp />;
}

function ShowroomApp() {
  const wearing = useWearing();
  const mobile = useSyncExternalStore(watchMobile, () => mobileQuery.matches, () => false);
  const searchRef = useRef<HTMLInputElement>(null);
  const { product, v9 } = wearing;
  const pathname = usePathname();
  const page: PageDef = PAGES.find((p) => p.href === pathname.split("?")[0]) ?? PAGES[0]!;
  const [search, setSearch] = useState("");
  const [helpOpen, setHelpOpen] = useState(false);

  const groups: RailGroup[] = useMemo(() => {
    const byGroup = new Map<string, PageDef[]>();
    for (const p of PAGES) {
      const terms = search.trim().toLowerCase().split(/\s+/);
      const text = [p.label, ...componentNames(p.href)].join(" ").toLowerCase();
      if (!terms.every(term => text.includes(term))) continue;
      const group = GROUPS[p.href] ?? p.group;
      byGroup.set(group, [...(byGroup.get(group) ?? []), p]);
    }
    return [...byGroup].sort((a, b) => GROUP_ORDER.indexOf(a[0]) - GROUP_ORDER.indexOf(b[0])).map(([label, pages]) => ({
      label,
      ...(label === REFERENCE ? { collapsible: true, defaultClosed: !search && !pages.includes(page) } : {}),
      items: pages.map((p) => ({ href: p.href, label: p.label, icon: <Icon name={p.icon} size={18} />, active: p === page, key: p.key })),
    }));
  }, [page, search]);
  const items = groups.flatMap((g) => g.items);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      for (const rail of document.querySelectorAll<HTMLElement>(".fx-rail-nav")) {
        const current = rail.querySelector<HTMLElement>('[aria-current="page"]');
        if (current && rail.clientHeight) {
          const offset = current.getBoundingClientRect().top - rail.getBoundingClientRect().top;
          if (offset < 0 || offset + current.offsetHeight > rail.clientHeight) rail.scrollTop += offset - rail.clientHeight / 2;
        }
      }
      const section = new URLSearchParams(pathname.split("?")[1]).get("section");
      if (section) {
        const target = document.getElementById(section);
        target?.scrollIntoView({ block: "start" });
        target?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [pathname]);

  const brandName = `${product.name} ${product.descriptor}`;
  const lockup = markUrl(product.fox, v9 ? "on-dark" : "on-light", v9);
  const head = markUrl(product.fox, "head", v9);
  // The Suite row: every den product, the worn one current; its button shows the other six heads.
  // The showroom names a product by species; the switcher draws heads by registry id.
  const registryId = (id: string) => ({ arctic: "recall", culpeo: "communications", vulpes: "library" })[id] ?? id;
  const suite: SwitcherLink[] = PRODUCTS.map((p) => ({
    id: registryId(p.id),
    name: `${p.name} ${p.descriptor}`,
    tagline: p.colour,
    href: `?product=${p.id}${location.hash}`,
    current: p.id === product.id,
    mark: p.name.slice(0, 2),
    color: "#5e584f",
  }));
  const Body = page.Page;

  return (
    <ConfirmProvider>
      <Sheets product={product.id} />
      <div className="fx-shell">
        <Rail
          label="Showroom"
          skipTo="#showroom-content"
          storageKey="showroom:rail"
          goKeys={v9}
          brand={{
            href: "/overview",
            name: brandName,
            lockup: v9 ? (
              <span className="fx-rail-lockup">
                <img src={lockup} alt="" />
                <img className="fx-rail-byline" src={bylineDark} alt="" />
              </span>
            ) : lockup ? (
              <img src={lockup} alt="" height={26} />
            ) : (
              <strong>{brandName}</strong>
            ),
            lockupOnLight: <img src={markUrl(product.fox, "on-light", v9)} alt="" height={22} />,
            mark: head ? <img src={head} alt="" width={32} height={32} /> : <strong>{product.name[0]}</strong>,
            topbarMark: lockup ? <img src={lockup} alt="" height={22} /> : <strong>{brandName}</strong>,
          }}
          beforeNav={({ collapsed }) => <div className="sr-rail-tools">
            <label className="sr-rail-search"><span className="fx-sr-only">Find a component or page</span><input ref={node => { if (!mobile && node?.closest(".fx-rail")) searchRef.current = node; }} data-fx-search type="search" placeholder={collapsed ? "/" : "Find a component…"} value={search} onChange={event => setSearch(event.target.value)} /></label>
            {!collapsed && <AppSwitcher app={registryId(product.id)} links={suite} />}
            {search && <span className="sr-search-result" role="status">{items.length ? `${items.length} pages` : "No matching pages"}</span>}
          </div>}
          groups={groups}
          account={{ name: "Dana Whitfield", email: "dana@northwind.example", role: "Admin", signOutAction: "#" }}
          fox
        />
        <main className="fx-shell-main" id="showroom-content" tabIndex={-1}>
          <TopBar className="sr-topbar" aria-label="Top bar" crumbs={[{ label: "Showroom", href: "/overview" }, { label: page.label }]} actions={<>
            <div className="sr-desktop-picker"><Segmented
              label="Product"
              size="sm"
              options={PRODUCTS.map((p) => ({ value: p.id, label: p.name }))}
              value={product.id}
              onValueChange={wearing.setProduct}
            /></div>
            <div className="sr-mobile-picker"><Menu><MenuButton label="Product" value={product.name} size="sm" /><MenuContent><MenuRadioGroup value={product.id} onValueChange={wearing.setProduct}>{PRODUCTS.map(p => <MenuRadioItem key={p.id} value={p.id}>{p.name}</MenuRadioItem>)}</MenuRadioGroup></MenuContent></Menu></div>
            <Segmented label="Reading direction" size="sm" options={[{ value: "ltr", label: "LTR" }, { value: "rtl", label: "RTL" }]} value={wearing.rtl ? "rtl" : "ltr"} onValueChange={(value) => wearing.setRtl(value === "rtl")} />
            <Segmented
              label="Den canon v9"
              size="sm"
              options={[
                { value: "on", label: "v9 on" },
                { value: "off", label: "v9 off (today)" },
              ]}
              value={v9 ? "on" : "off"}
              onValueChange={(value) => wearing.setV9(value === "on")}
            />
            <Help
              about={<p>{page.about}</p>}
              shortcuts={[everywhere(goToLetters(items), { mac: isMac() })]}
              docs={null}
              open={helpOpen}
              onOpenChange={setHelpOpen}
            />
          </>} />
          {mobile && <div className="sr-mobile-search"><label><span className="fx-sr-only">Find a component or page</span><input ref={searchRef} className="fx-input" data-fx-search type="search" placeholder="Find a component…" value={search} onChange={event => setSearch(event.target.value)} /></label>{search && <div className="sr-search-pages" role="region" aria-label="Matching pages">{items.length ? items.map(item => <a key={item.href} className="sr-link" href={`#${item.href}`} onClick={() => setSearch("")}>{item.label}</a>) : <span>No matching pages</span>}</div>}</div>}
          {!landed.v9Chassis && <p className="fx-hint sr-page">css/den-v9.css has not landed yet: v9 on shows the new components only.</p>}
          {page.supersededBy && <Superseded page={page} />}
          <Body key={page.href} product={product} v9={v9} />
        </main>
      </div>
      <SuiteKeys searchRef={searchRef} destinations={items} navigate={navigate} onHelp={() => setHelpOpen(true)} app={product.id as AppId} />
      <Toaster drawCheck />
    </ConfirmProvider>
  );
}

/** A canon reference page says what it is and which Library page replaces it. */
function Superseded({ page }: { page: PageDef }) {
  const library = PAGES.find(p => p.href === page.supersededBy);
  if (!library) return null;
  return <Banner tone="plain" live="off" className="sr-superseded" action={<Link href={`#${library.href}`} standalone>Open {library.label}</Link>}>
    This page shows the v9 lab&rsquo;s reference look. For new screens, use {library.label} in the Library.
  </Banner>;
}
