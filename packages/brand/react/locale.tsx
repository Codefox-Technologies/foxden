"use client";

import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { todayInZone } from './date-parse';
import { DEFAULT_LOCALE, localeDirection, mergeMessages, viewerTimeZone, type LocaleDirection, type LocaleSettings, type MessageOverrides } from './locale-defaults';

/**
 * Locale, time zone, reading direction and the library's words, given once near the root of a product. Without a
 * provider every component reads DEFAULT_LOCALE. A server component cannot read context, so one that formats on
 * the server takes a locale prop (or its lang attribute) instead.
 * Set lang and dir on <html> from the same values (useLocale().direction, or localeDirection(locale) on the
 * server): the layout and the arrow keys follow dir, not the provider. A word that is a function cannot cross from
 * the server to the client: build that dictionary in a small client module and render the provider there.
 * "Today" and wall times depend on the viewer's zone, which the server does not know: tell it (a cookie or a
 * profile setting passed as timeZone), or render a zone-independent form and correct it on the client, as useToday
 * does.
 */
const LocaleContext = createContext<LocaleSettings>(DEFAULT_LOCALE);

interface LocaleProviderProps {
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
/**
 * Today as an ISO day, safe to hydrate. A supplied day always wins. With a zone (the argument, else the
 * provider's) the server and the client both compute it there. With no zone the server renders UTC and the client
 * switches to the viewer's own as it hydrates.
 */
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
