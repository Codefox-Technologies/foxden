-- Library, 0012: mirrored spaces (docs/2026-10-30-library-design.md §5.7, §8.1). A mirrored space is a
-- read-only copy of chosen paths in a git repository, kept current on every push: each file a page,
-- each commit that touched it a version (the git importer, lib/import/git.ts, run on every push).
--
-- 1. `mirrors`: what one mirrored space follows (a repository, a branch, path globs); the credential
--    that reads a private repository and the secret its webhook is signed with, each sealed with the
--    app's secret (the shared secretbox) and never shown in a page; the explicit choice §5.7 asks of
--    the admin who set it up, when the space's readers may not all read the repository; and how far
--    it has got: the last commit mirrored, when it last ran, and why it last failed.
-- 2. `mirror_files`: each file the mirror holds at its last commit, by path, and the page it is. A run
--    reads the commits since `last_commit`, finds the pages they touch here, and replaces these rows
--    and moves `last_commit` in one transaction at its end: a run that dies half way runs again from
--    the same place and finds the same pages.
-- 3. `mirror_deliveries`: every webhook delivery taken, by its delivery id, so a replayed one is
--    refused (GitHub's signature covers the body only, with no time in it).

CREATE TABLE mirrors (
  space_id           text PRIMARY KEY,
  organisation_id    text NOT NULL,
  repository         text NOT NULL CHECK (length(repository) BETWEEN 1 AND 500),
  branch             text NOT NULL CHECK (length(branch) BETWEEN 1 AND 200),
  paths              text[] NOT NULL CHECK (cardinality(paths) BETWEEN 1 AND 100),
  credential         text,
  webhook_secret     text NOT NULL,
  readers_chosen_by  text,
  readers_chosen_at  timestamptz,
  last_commit        text CHECK (last_commit IS NULL OR last_commit ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  last_run_at        timestamptz,
  last_error         text,
  created_by         text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, space_id),
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, created_by) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, readers_chosen_by) REFERENCES users (organisation_id, id),
  CONSTRAINT mirrors_readers_choice CHECK ((readers_chosen_by IS NULL) = (readers_chosen_at IS NULL))
);

CREATE TABLE mirror_files (
  organisation_id  text NOT NULL,
  space_id         text NOT NULL,
  path             text NOT NULL,
  page_id          text NOT NULL,
  PRIMARY KEY (space_id, path),
  FOREIGN KEY (organisation_id, space_id) REFERENCES mirrors (organisation_id, space_id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, space_id, page_id) REFERENCES pages (organisation_id, space_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX mirror_files_page_idx ON mirror_files (page_id);

CREATE TABLE mirror_deliveries (
  delivery_id      text PRIMARY KEY CHECK (length(delivery_id) BETWEEN 1 AND 100),
  organisation_id  text NOT NULL,
  space_id         text NOT NULL,
  received_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, space_id) REFERENCES mirrors (organisation_id, space_id) ON DELETE CASCADE
);
