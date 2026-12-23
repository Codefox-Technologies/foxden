import { HEAD } from "@/lib/brand/head";

/** The line is at most 100 characters; the guide at most 1,500, starting with the area's name and a colon. */
export const SOCIAL_LINE = "posts to the company's networks, and the calendar of all that goes out";
export const SOCIAL_GUIDE =
  "Social: list_social_accounts gives account_id; create_post (first_comment, leave_out_signature, or thread for a " +
  "thread's later parts, when wanted), then check_post shows each network's version. publish_post, schedule_post, " +
  "add_post_to_queue and repeat_post ask while the hold is on; only its owner releases a post on a person's own account, " +
  "and LinkedIn always waits for a person. add_post_to_queue takes the next free posting time; " +
  "get_posting_times says an account's times, its next free ones and its best hour; set_posting_times is a person's who " +
  `can manage ${HEAD.name}. repeat_post makes dated posts, stop_repeats takes the rest off. set_account_signature sets what each post to an account ends with. ` +
  "add_post_note leaves a team note " +
  "(mention_ids from get_post's can_mention), never posted. create_post_share_link shows a post outside (held); " +
  "shorten_post_link shortens a post's link; a post " +
  "whose short link is not live does not go. " +
  "get_post_feeds says whether new blog posts or feed entries become drafts; " +
  "set_post_feed is a person's who " +
  `can manage ${HEAD.name}. list_calendar shows what goes out. TikTok, YouTube, X and the rest go through the ` +
  "company's posting service: list_posting_services says what it reaches; YouTube and Reddit need a title. A video: " +
  "upload_video, then video_id; a PDF: upload_document. TikTok needs network_options.tiktok.privacy, never chosen for the person.";
export const SOCIAL_TITLE = "social posts and a calendar of everything that goes out";
