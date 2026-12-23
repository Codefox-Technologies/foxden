import type { CSSProperties, ReactNode } from "react";
import { CodefoxByline, ProductLockup } from "@/packages/brand/react/Lockup";
import pub from "@/app/public-pages.module.css";

export function ScreenBrand() {
  return (
    <>
      <ProductLockup app="corsac" height={32} ground="light" />
      <CodefoxByline ground="light" className={pub.byline} />
    </>
  );
}

/** One byline per view, so a view renders exactly one of these. */
export function BrandScreen({
  brand = <ScreenBrand />,
  style,
  children,
}: {
  brand?: ReactNode;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <main className="fx-screen" style={style}>
      <section className={`fx-card fx-screen-card ${pub.screenCard}`}>
        {brand != null && <div className="fx-screen-brand">{brand}</div>}
        {children}
      </section>
    </main>
  );
}

export function PublicPage({
  label,
  mark,
  style,
  children,
}: {
  label: string;
  mark?: ReactNode;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div className={pub.shell} style={style}>
      {/* The descriptor only ever appears through the asset. */}
      <header className={pub.chrome}>
        <div className={pub.chromeRow}>
          {mark ?? <ProductLockup app="corsac" height={15} ground="light" />}
          <span className={pub.chromeRule} aria-hidden />
          <span className={pub.chromeLabel}>{label}</span>
        </div>
      </header>
      {children}
    </div>
  );
}

export const PUBLIC_COLUMN = 920;

export const PUBLIC_READING = 720;
