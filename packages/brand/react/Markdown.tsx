import type { AnchorHTMLAttributes, ComponentType, ReactNode } from "react";
import { cx } from "./cx";
import { linkAttrs, showsImage, type MarkdownImages } from "./markdown";

/**
 * The suite's one way to draw an authored body as Markdown (Culpeo's messages
 * and knowledge text, Pulse's updates and plans). What every product gets:
 *
 * - **GitHub-flavoured Markdown**: tables, strikethrough, task lists, bare URLs.
 * - **No raw HTML.** react-markdown renders none unless `rehype-raw` is added,
 *   and it is not: a `<script>` or `<img onerror>` in a body is shown as text.
 * - **Safe hrefs.** `defaultUrlTransform` (react-markdown's default, never
 *   replaced here) empties every protocol outside http, https, mailto and tel,
 *   so a `javascript:` link cannot become a working one. A link that leaves the
 *   app opens in its own tab with no referrer (`linkAttrs`). A product's
 *   `components` cannot replace `a` or `img`, so no surface can drop that.
 * - **One class, `fx-markdown`**, whose ui.css rule keeps a wide code block or
 *   image inside its column. Everything about how it looks is the product's,
 *   through `className` and `components`; nothing here names a colour.
 *
 * What differs between products is a prop, not a fork: `remarkPlugins` adds to
 * GFM (Culpeo passes `remark-breaks`, because people type messages with single
 * newlines), `images` gates pictures (Pulse admits only its own attachment
 * URLs in a public update), `components` restyles elements (Pulse's plan).
 *
 * **Why a factory.** Every product typechecks all of `packages/brand/react`
 * through its symlink, and most have no react-markdown, so this file cannot
 * import it. A product that renders Markdown binds the renderer once, in its
 * own tree, where its own copies resolve with no alias:
 *
 *     const Markdown = createMarkdown(ReactMarkdown, remarkGfm);
 *
 * The types flow from the renderer passed in, so `components` is still
 * react-markdown's own `Components` (less `a` and `img`).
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
