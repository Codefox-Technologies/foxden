"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { hrefWith } from "@codefox/shared/list/params.ts";
import { Input } from "@/packages/brand/react/controls";
import { useDebounced } from "@/packages/brand/react/use-debounced";

/**
 * A server-drawn list's search box that narrows the list as the person types (H3, H7): once the words hold still
 * the address takes them (`?q=`, by `hrefWith`, replacing the entry rather than adding one), so the server draws the
 * narrowed list and Back from a row lands on the list as it was left. The other parameters stay, except the ones
 * named in `drop` (a keyset cursor, which belongs to the old words). It still posts as `name` with its form, so Enter
 * works as before.
 */
export function UrlSearch({ name = "q", drop = ["cursor"], ...props }: Omit<ComponentProps<typeof Input>, "value" | "defaultValue" | "onChange"> & {
  name?: string;
  /** Parameters a change of words drops. */
  drop?: readonly string[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const inUrl = params.get(name) ?? "";
  const [value, setValue] = useState(inUrl);
  const settled = useDebounced(value.trim(), 250);
  // What this box last asked the address for, and everything it asked for: the address catching up with an earlier
  // keystroke a moment later is not news to it.
  const last = useRef(inUrl);
  const written = useRef(new Set([inUrl]));

  // The address changed under it (Back, a filter, a link): the box says what the list shows.
  useEffect(() => {
    if (inUrl === last.current || written.current.has(inUrl)) return;
    last.current = inUrl;
    setValue(inUrl);
  }, [inUrl]);

  useEffect(() => {
    if (settled === last.current) return;
    last.current = settled;
    written.current.add(settled);
    const rest = Object.fromEntries([...params.entries()].filter(([k]) => k !== name && !drop.includes(k)));
    router.replace(hrefWith(pathname, { ...rest, [name]: settled }), { scroll: false });
    // Only the settled words write; the address they are added to is read as it stands.
  }, [settled]);

  return <Input {...props} type="search" name={name} value={value} onChange={(e) => setValue(e.target.value)} />;
}
