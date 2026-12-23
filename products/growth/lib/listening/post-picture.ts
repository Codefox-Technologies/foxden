import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { posts } from "@/lib/db/schema";
import { postPictures } from "@/lib/home/brief";
import { getVideo } from "@/lib/social/videos";

export async function postPicture(dbx: DbOrTx, postId: string | null | undefined): Promise<string | null> {
  if (!postId) return null;
  const picture = (await postPictures(dbx, [postId])).get(postId);
  if (picture) return picture;
  const [row] = await dbx.select({ video: posts.video }).from(posts).where(eq(posts.id, postId)).limit(1);
  return row?.video?.video_id ? ((await getVideo(dbx, row.video.video_id))?.cover ?? null) : null;
}
