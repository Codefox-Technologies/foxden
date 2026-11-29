import type { ComponentProps } from "react";

/** `next/link` for the showroom: an in-app href becomes a hash route. */
export default function Link({ href, ...props }: Omit<ComponentProps<"a">, "href"> & { href: string; prefetch?: boolean; scroll?: boolean }) {
  const { prefetch: _prefetch, scroll: _scroll, ...rest } = props as typeof props & { prefetch?: boolean; scroll?: boolean };
  const target = href.startsWith("/") ? `#${href}` : href;
  return <a href={target} {...rest} />;
}
