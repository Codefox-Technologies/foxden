import type { AreaTopicId } from "@/lib/notifications/topics";

/** The bell offers a topic only once some area writes it. */
export const analyticsTopics: readonly AreaTopicId[] = ["asks", "answers", "traffic"];
