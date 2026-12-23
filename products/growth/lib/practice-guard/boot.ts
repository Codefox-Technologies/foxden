import { bootPracticeGuard } from "./guard";

/** The worker and the sender import this first, so the guard holds the process before anything else runs. */
bootPracticeGuard();
