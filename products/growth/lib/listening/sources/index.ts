import { bluesky } from "./bluesky";
import { externalReviews, socialSearch } from "./data-search";
import { feeds } from "./feeds";
import { webSearch } from "./web-search";
import { github } from "./github";
import { stackExchange } from "./stack-exchange";
import { hackerNews } from "./hacker-news";
import { mastodon } from "./mastodon";
import { news } from "./news";
import { postingThreads, postingX } from "./posting-search";
import { practised } from "./practice";
import { reddit } from "./reddit";
import type { ListeningSource } from "./types";

/**
 * In the order the Sources page draws them. Each is the real one unless `LISTENING_FAKE_DIR` is set. A signed push
 * provider (`provider:<slug>`) is not here: it posts to Growth.
 */
const definitions = [bluesky, mastodon, hackerNews, news, feeds, reddit, postingX, postingThreads, github, stackExchange, webSearch, socialSearch, externalReviews];
export type OpenSourceId = (typeof definitions)[number]["id"];
export const OPEN_SOURCES: readonly ListeningSource[] = definitions.map(practised);

const BY_ID = new Map<string, ListeningSource>(OPEN_SOURCES.map((s) => [s.id, s]));

/** The built-in source with this id, or null. */
export const sourceOf = (id: string): ListeningSource | null => BY_ID.get(id) ?? null;
