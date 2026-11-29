-- A notice can now name one person, not only `@here` or a user group.
--
-- The reason is a measurement rather than a preference. On 28 October 2026 a walk on the live
-- workspace found that Slack answers `ok` to a mention of a user group that does not exist, stores
-- the mention verbatim and notifies nobody: a wrong group ID fails silently in every direction,
-- and Culpeo cannot tell from the post that it did. That workspace also has no user groups at
-- all — they are not on every Slack plan — so the only mention a small team there could use was
-- `@here`, which notifies everyone in the channel whether or not they handle conversations.
--
-- A person is the case Slack lets us get right. Unlike a group, a user ID can be confirmed before
-- it is stored (`users.info`, under the `users:read` scope the app already asks for), so the
-- picker offers real people and a pasted ID is checked rather than hoped over.
--
-- Two columns rather than reusing `mention_group_id`: the kinds are mutually exclusive, but the
-- existing column is named for a group and constrained to `^S…`, and a column whose meaning
-- depends on another column's value is how a reader comes to trust the wrong thing. The two
-- `mention` kinds keep their own storage, and the constraints below keep exactly one of them
-- filled.
alter table slack_inbox_settings
  drop constraint if exists slack_inbox_settings_mention_check;

alter table slack_inbox_settings
  add constraint slack_inbox_settings_mention_check
  check (mention in ('none', 'here', 'group', 'person'));

alter table slack_inbox_settings
  add column mention_user_id text check (mention_user_id ~ '^U[A-Z0-9]{2,30}$'),
  add column mention_user_label text check (char_length(mention_user_label) between 1 and 120);

-- Normalise before constraining. `setSlackInboxSettings` already clears the group when the kind
-- stops being `group`, so no row here should carry a stale one — but "should" is the word that
-- aborts somebody else's upgrade. This migration ships to self-hosters whose rows this project
-- has never seen, and a migration that can fail on a state the code merely happens not to produce
-- is a migration that strands an install half-upgraded. Both databases this project operates were
-- checked first and neither has such a row; the update is here for the ones it cannot check.
update slack_inbox_settings set mention_group_id = null, mention_group_label = null
  where mention <> 'group' and (mention_group_id is not null or mention_group_label is not null);

-- Each kind requires its own target, and neither target may linger once the kind changes: a
-- stale ID left behind is a mention that comes back when somebody switches the kind back.
alter table slack_inbox_settings
  add constraint slack_inbox_settings_mention_person
  check (mention <> 'person' or mention_user_id is not null);

alter table slack_inbox_settings
  add constraint slack_inbox_settings_mention_one_target
  check (
    (mention = 'group' and mention_user_id is null)
    or (mention = 'person' and mention_group_id is null)
    or (mention in ('none', 'here') and mention_group_id is null and mention_user_id is null)
  );
