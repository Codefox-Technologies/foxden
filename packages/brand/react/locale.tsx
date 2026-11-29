"use client";

import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { todayInZone } from './date-parse';
import { DEFAULT_LOCALE, localeDirection, mergeMessages, viewerTimeZone, type LocaleDirection, type LocaleSettings, type MessageOverrides } from './locale-defaults';

/** Locale, time zone, reading direction and the library's own words, given
 * once near the root of a product. Without a provider every component reads
 * DEFAULT_LOCALE, which reproduces the library as it rendered before this
 * existed. A server component cannot read context, so a den component that
 * formats on the server takes a locale prop (or its lang attribute) instead,
 * and a pure helper takes a locale argument. Import the defaults themselves
 * from locale-defaults, which is server-safe.
 *
 * The provider draws no element. Set lang and dir on <html> from the same
 * values (useLocale().direction, or localeDirection(locale) on the server):
 * the layout follows dir, and so do the arrow keys, which read the direction
 * an element is actually laid out in rather than trusting the provider.
 *
 * A server component may render the provider with strings, but a word that
 * is a function (a plural, a sentence with a date in it) cannot cross from
 * the server to the client: build that dictionary in a small client module
 * and render the provider there.
 *
 * Time zones and hydration: a "today" or a wall time depends on the viewer's
 * zone, which the server does not know. Either tell the server the viewer's
 * zone (a cookie or a profile setting passed as timeZone), or let the server
 * render a zone-independent form and correct it on the client without moving
 * anything. useToday does the second: with no zone given anywhere the server
 * renders today in UTC, and hydration moves only the today mark to the
 * viewer's own day.
 */
const LocaleContext = createContext<LocaleSettings>(DEFAULT_LOCALE);

export interface LocaleProviderProps {
  /** BCP 47 locale for dates, numbers and names; defaults to the enclosing provider's, else "en-GB". */
  locale?: string;
  /** IANA time zone for "today" and wall times; defaults to the enclosing provider's, else each component's own default. */
  timeZone?: string;
  /** Reading direction; defaults to the locale's own direction when a locale is given, else the enclosing provider's. */
  direction?: LocaleDirection;
  /** Overrides for the library's own words, by family; anything not named keeps the enclosing provider's text. */
  messages?: MessageOverrides;
  /** The part of the product these settings apply to. */
  children?: ReactNode;
}

/** Sets the locale, time zone, direction and words for every den component inside it. Nested providers inherit what they do not name. */
export function LocaleProvider({ locale, timeZone, direction, messages, children }: LocaleProviderProps) {
  const parent = useContext(LocaleContext);
  const value = useMemo<LocaleSettings>(() => ({
    locale: locale ?? parent.locale,
    timeZone: timeZone ?? parent.timeZone,
    direction: direction ?? (locale ? localeDirection(locale) : parent.direction),
    messages: messages ? mergeMessages(parent.messages, messages) : parent.messages,
  }), [parent, locale, timeZone, direction, messages]);
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

/** The nearest provider's settings, or DEFAULT_LOCALE without one. */
export function useLocale(): LocaleSettings {
  return useContext(LocaleContext);
}

const unchanging = () => () => {};
/** Today as an ISO day, safe to hydrate. A supplied day always wins. With a
 * zone (the argument, else the provider's) the server and the client both
 * compute it there, so the server must be told the viewer's zone. With no
 * zone the server renders UTC and the client switches to the viewer's own
 * zone as it hydrates; a client-only render uses the viewer's zone at once. */
export function useToday(today?: string, timeZone?: string): string {
  const context = useLocale();
  const zone = timeZone ?? context.timeZone;
  return useSyncExternalStore(unchanging,
    () => today ?? todayInZone(zone ?? viewerTimeZone()),
    () => today ?? todayInZone(zone ?? 'UTC'));
}

/** The direction an element is laid out in, wherever dir was set on the page.
 * Arrow keys follow this, so they always match what the viewer sees. */
export function readingDirection(element: Element | null | undefined): LocaleDirection {
  if (!element || typeof getComputedStyle !== 'function') return 'ltr';
  return getComputedStyle(element).direction === 'rtl' ? 'rtl' : 'ltr';
}
