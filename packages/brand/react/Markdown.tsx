import type { AnchorHTMLAttributes, ComponentType, ReactNode } from "react";
import { cx } from "./cx";
import { linkAttrs, showsImage, type MarkdownImages } from "./markdown";

/**
 * The suite's one way to draw an authored body as Markdown.
 * - No raw HTML: `rehype-raw` must never be added, so a `<script>` or `<img onerror>` is shown as text.
 * - Safe hrefs: react-markdown's `defaultUrlTransform` is never replaced; it empties every protocol outside http,
 * https, mailto and tel. A link that leaves the app opens in its own tab with no referrer. `components` cannot
 * replace `a` or `img`, so no surface can drop that.
 * - `images` gates pictures; `remarkPlugins` adds to GFM.
 * A factory, because products without react-markdown typecheck this file too. Bind it once in the product's own
 * tree: `const Markdown = createMarkdown(ReactMarkdown, remarkGfm);`
 */
type Renderer<C, P> = ComponentType<{
  children?: string | null;
  components?: C | null;
  remarkPlugins?: P[] | null;
}>;

type AnchorProps = AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown; children?: ReactNode };
type ImageProps = { src?: unknown; alt?: string };

export function createMarkdown<C extends object, P>(Renderer: Renderer<C, P>, gfm: NoInfer<P>) {
  return function Markdown({
    children,
    className,
    components,
    remarkPlugins = [],
    images = true,
  }: {
    children: string;
    className?: string;
    /** Element overrides. `a` and `img` are the suite's and are not overridable. */
    components?: Omit<C, "a" | "img">;
    /** Plugins run after GFM. */
    remarkPlugins?: P[];
    images?: MarkdownImages;
  }) {
    const suite = {
      a: ({ node: _node, href, children, ...rest }: AnchorProps) => (
        <a {...rest} href={href} {...linkAttrs(href)}>
          {children}
        </a>
      ),
      img: ({ src, alt }: ImageProps) =>
        showsImage(src, images) ? <img src={src} alt={alt ?? ""} loading="lazy" /> : null,
    };
    return (
      <div className={cx("fx-markdown", className)}>
        <Renderer remarkPlugins={[gfm, ...remarkPlugins]} components={{ ...components, ...suite } as C}>
          {children}
        </Renderer>
      </div>
    );
  };
}
