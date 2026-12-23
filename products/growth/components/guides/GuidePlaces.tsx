import NextLink from "next/link";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Link } from "@/packages/brand/react/Link";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { StateMark } from "@/components/moments/StateMark";
import { MakeLandingPage } from "@/components/guides/MakeLandingPage";
import { getDb } from "@/lib/db/client";
import { postsShowingGuide } from "@/lib/blog/showing";
import { whereGuideShown, type GuideRow } from "@/lib/guides/guides";
import { UNTITLED_POST } from "@/lib/blog/words";
import { pageAddress } from "@/lib/pages/pages";
import { postAddress } from "@/lib/blog/posts";
import { placeholder } from "@/lib/sites/loader";
import { sitesShowingGuide } from "@/lib/sites/sites";
import { makeLandingPageAction } from "@/app/(app)/guides/actions";

function shows(p: { live: boolean; draft: boolean }): { state: "published" | "draft"; label: string } {
  if (p.live && p.draft) return { state: "published", label: "Live, and in its draft" };
  return p.live ? { state: "published", label: "Live, not in its draft" } : { state: "draft", label: "In its draft, not live yet" };
}

export async function GuidePlaces({ guide }: { guide: GuideRow }) {
  const db = getDb();
  const [pages, onSites, onBlog] = await Promise.all([whereGuideShown(db, guide.id), sitesShowingGuide(db, guide.id), postsShowingGuide(db, guide.id)]);
  const archived = guide.archivedAt !== null;
  const make = archived ? null : <MakeLandingPage action={makeLandingPageAction.bind(null, guide.id)} primary={false} />;

  return (
    <>
        <section className="growth-stack" aria-labelledby="growth-guide-pages">
          <SectionHead id="growth-guide-pages" title="On pages" count={pages.length} aside="Each page whose live version or draft offers this guide in a Guide block." actions={pages.length ? make : null} />
          {pages.length === 0 ? (
            <EmptyState
              bare
              headingLevel={3}
              title="Not on a page yet"
              hint="Make a landing page for it: its title and cover at the top, a few lines on what is in it, and the box to ask for it. Or add a Guide block to any page."
              action={make ?? undefined}
            />
          ) : (
            <Table caption="Pages that offer this guide" stack="line" className="growth-lined" layout="fixed">
              <THead>
                <Tr>
                  <Th>Page</Th>
                  <Th width={240}>Offers it</Th>
                </Tr>
              </THead>
              <TBody>
                {pages.map((p) => {
                  const address = pageAddress(p, p.host ? { host: p.host } : null).replace(/^https?:\/\//, "");
                  return (
                    <Tr key={p.pageId} href={`/pages/${p.pageId}`}>
                      <Td>
                        <IdentCell
                          title={
                            <Link asChild>
                              <NextLink href={`/pages/${p.pageId}`}>{p.name}</NextLink>
                            </Link>
                          }
                          titleText={p.name}
                          sub={address}
                        />
                      </Td>
                      <Td>
                        <StateMark {...shows(p)} />
                      </Td>
                    </Tr>
                  );
                })}
              </TBody>
            </Table>
          )}
        </section>
        <section className="growth-stack" aria-labelledby="growth-guide-posts">
          <SectionHead id="growth-guide-posts" title="On the blog" count={onBlog.posts.length} aside="Each post whose live version or draft offers this guide in a Guide block." />
          {onBlog.endOfEveryPost ? (
            <p className="growth-muted">
              It is the end of every post: each live post offers it after its last block, as{" "}
              <Link asChild>
                <NextLink href="/blog/settings">Blog settings</NextLink>
              </Link>{" "}
              says.
            </p>
          ) : null}
          {onBlog.posts.length ? (
            <Table caption="Blog posts that offer this guide" stack="line" className="growth-lined" layout="fixed">
              <THead>
                <Tr>
                  <Th>Post</Th>
                  <Th width={240}>Offers it</Th>
                </Tr>
              </THead>
              <TBody>
                {onBlog.posts.map((p) => (
                  <Tr key={p.postId} href={`/blog/${p.postId}`}>
                    <Td>
                      <IdentCell
                        title={
                          <Link asChild>
                            <NextLink href={`/blog/${p.postId}`}>{p.headline || UNTITLED_POST}</NextLink>
                          </Link>
                        }
                        titleText={p.headline || UNTITLED_POST}
                        sub={postAddress(p, onBlog.host ? { host: onBlog.host } : null).replace(/^https?:\/\//, "")}
                      />
                    </Td>
                    <Td>
                      <StateMark {...shows(p)} />
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          ) : onBlog.endOfEveryPost ? null : (
            <EmptyState headingLevel={3} title="No post offers it yet" hint="Add a Guide block to a post, or make it the end of every post on Blog settings." />
          )}
        </section>
        <section className="growth-stack" aria-labelledby="growth-guide-site">
          <SectionHead id="growth-guide-site" title="On your website" count={onSites.length} aside="Paste this where the guide should appear on a page of your own website." />
          {onSites.length ? (
            <Table caption="Your websites that show this guide" stack="line" className="growth-lined" layout="fixed">
              <THead>
                <Tr>
                  <Th>Website</Th>
                  <Th width={240}>Shows it</Th>
                </Tr>
              </THead>
              <TBody>
                {onSites.map((s) => (
                  <Tr key={s.id} href={`/sites/${s.id}`}>
                    <Td>
                      <IdentCell
                        title={
                          <Link asChild>
                            <NextLink href={`/sites/${s.id}`}>{s.name}</NextLink>
                          </Link>
                        }
                        titleText={s.name}
                        sub={s.origins.map((o) => o.replace(/^https?:\/\//, "")).join(", ")}
                      />
                    </Td>
                    <Td>
                      <StateMark {...(s.live ? { state: "published" as const, label: "On, where its placeholder is" } : { state: "draft" as const, label: "Listed, but the site is off" })} />
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          ) : null}
          <CodeBlock label="Where the guide appears" language="html" code={placeholder("guide", guide.publicKey)} wrap />
          <p className="growth-muted growth-guide-site-line">
            It shows there once the site lists the guide on{" "}
            <Link asChild>
              <NextLink href="/sites">On your site</NextLink>
            </Link>
            , and takes requests as it does on a page.
          </p>
        </section>
    </>
  );
}
