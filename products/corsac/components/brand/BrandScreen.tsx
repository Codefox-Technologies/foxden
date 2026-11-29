import type { CSSProperties, ReactNode } from "react";
import { CodefoxByline, ProductLockup } from "@/packages/brand/react/Lockup";
import pub from "@/app/public-pages.module.css";

/**
 * The lockup and byline block on top of an entry card: the shipped
 * CORSAC · SIGN lockup (the one place the descriptor appears) with the canon
 * byline device under it, never the anchor wordmark (brand.md §1). It is the
 * `brand` of every `SignInScreen` (sign in, first boot, an invitation, a
 * password reset) and the top of `BrandScreen` below.
 */
export function ScreenBrand() {
  return (
    <>
      <ProductLockup app="corsac" height={32} ground="light" />
      <CodefoxByline ground="light" className={pub.byline} />
    </>
  );
}

/**
 * One card alone on the white page: the library's standing screen
 * (`ui.css` `.fx-screen*`, the frame `SignInScreen` draws), for the screens
 * that are not the suite's sign-in card: a direct signing link, and the
 * signer's own screens (finished, closed, waiting, the access
 * code). `brand` is the block above the title: the lockup by default, the
 * organisation's mark on a branded ceremony, or nothing. brand.md §1: one
 * byline per view, so a view renders exactly one of these.
 */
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

/**
 * A public page that reads like the dashboard without its rail (verify,
 * trust, limitations): a white top bar with the lockup (or the
 * organisation's mark) and the page's name, then the page, a head band and
 * a centred column, which the page brings.
 */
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
      {/* The shipped lockup replaces the live-text brand, the descriptor
          only ever appears via the asset (brand.md §1); the page label
          stays live text. */}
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

/** The column a public page centres its body in, gutters included; the head band lines up with it. */
export const PUBLIC_COLUMN = 920;

/** A reading page's column (trust, limitations): a card whose prose holds the library's 68ch measure, gutters included. */
export const PUBLIC_READING = 720;
