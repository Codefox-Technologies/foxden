-- The old data room's database (tools/data-room/lib/db.mjs's schema), made by generate.mjs. Made-up people and tokens.
BEGIN;
CREATE TABLE room_state (
  room TEXT PRIMARY KEY,
  nda_unlocked INTEGER NOT NULL,
  nda_signed_on TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE invitees (
  id INTEGER PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  room TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT,
  fennec_contact_id TEXT,
  fennec_deal_id TEXT,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  first_seen_at INTEGER,
  last_seen_at INTEGER,
  alerted_at INTEGER
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  invitee_id INTEGER NOT NULL REFERENCES invitees(id),
  started_at INTEGER NOT NULL,
  last_beat_at INTEGER NOT NULL,
  first_doc TEXT,
  last_doc TEXT,
  last_section TEXT,
  ua_family TEXT,
  finalised_at INTEGER,
  fennec_state TEXT NOT NULL DEFAULT 'pending',
  fennec_activity_id TEXT,
  fennec_dirty INTEGER NOT NULL DEFAULT 0,
  fennec_attempts INTEGER NOT NULL DEFAULT 0,
  fennec_error TEXT,
  last_counted_at INTEGER,
  final_at INTEGER,
  fennec_next_at INTEGER NOT NULL DEFAULT 0,
  fennec_failing_since INTEGER,
  fennec_synced_at INTEGER
);
CREATE TABLE doc_reads (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  doc TEXT NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 0,
  max_depth REAL NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, doc)
);
CREATE TABLE section_reads (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  doc TEXT NOT NULL,
  section TEXT NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, doc, section)
);
CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  invitee_id INTEGER NOT NULL,
  session_id TEXT,
  kind TEXT NOT NULL,
  doc TEXT,
  at INTEGER NOT NULL,
  data TEXT
);
CREATE TABLE questions (
  id INTEGER PRIMARY KEY,
  invitee_id INTEGER NOT NULL,
  session_id TEXT,
  doc TEXT,
  section TEXT,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  done_at INTEGER,
  next_at INTEGER NOT NULL DEFAULT 0,
  failing_since INTEGER
);
CREATE INDEX invitees_room ON invitees(room);
CREATE INDEX sessions_invitee ON sessions(invitee_id);
CREATE INDEX events_invitee ON events(invitee_id, at);
INSERT INTO invitees (id, token, room, name, email, role, fennec_contact_id, fennec_deal_id, created_at, revoked_at, first_seen_at, last_seen_at, alerted_at) VALUES (1, 'Pfx7AbCdEfGhIjKlMnOpQr', 'apex', 'Ada Founder', 'ada@northwind.example', 'preview', NULL, NULL, 1790406000000, NULL, 1790406000000, 1790406240000, NULL);
INSERT INTO invitees (id, token, room, name, email, role, fennec_contact_id, fennec_deal_id, created_at, revoked_at, first_seen_at, last_seen_at, alerted_at) VALUES (2, 'Wfx7AbCdEfGhIjKlMnOpQr', 'apex', 'Willem Steyn', 'willem@apex.example', 'Sales and Marketing Executive', 'cnt_willem', 'dl_apex', 1790406000000, NULL, 1790493300000, 1790753523000, 1790493315000);
INSERT INTO invitees (id, token, room, name, email, role, fennec_contact_id, fennec_deal_id, created_at, revoked_at, first_seen_at, last_seen_at, alerted_at) VALUES (3, 'Zfx7AbCdEfGhIjKlMnOpQr', 'apex', 'Zia Kruger', 'zia@apex.example', 'Ops', NULL, NULL, 1790406000000, 1790758023000, 1790757303000, 1790757363000, 1790757318000);
INSERT INTO invitees (id, token, room, name, email, role, fennec_contact_id, fennec_deal_id, created_at, revoked_at, first_seen_at, last_seen_at, alerted_at) VALUES (4, 'Afx7AbCdEfGhIjKlMnOpQr', 'apex', 'Ravi Moodley', 'ravi@apex.example', 'Head of ICT', NULL, 'dl_apex', 1790406000000, NULL, 1790759823000, 1790759828000, NULL);
INSERT INTO invitees (id, token, room, name, email, role, fennec_contact_id, fennec_deal_id, created_at, revoked_at, first_seen_at, last_seen_at, alerted_at) VALUES (5, 'Tfx7AbCdEfGhIjKlMnOpQr', 'bramble', 'Thandi Mokoena', 'thandi@bramble.example', 'Procurement', 'cnt_thandi', 'dl_bramble', 1790406000000, NULL, 1790933288000, 1790933370000, 1790933303000);
INSERT INTO sessions (id, invitee_id, started_at, last_beat_at, first_doc, last_doc, last_section, ua_family, finalised_at, fennec_state, fennec_activity_id, fennec_dirty, fennec_attempts, fennec_error, last_counted_at, final_at, fennec_next_at, fennec_failing_since, fennec_synced_at) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 1, 1790406000000, 1790406240000, '_home', '_privacy', NULL, 'Safari on macOS', 1790406900000, 'skipped', NULL, 1, 0, 'no Fennec contact or deal on this invitee', 1790406240000, NULL, 0, NULL, NULL);
INSERT INTO sessions (id, invitee_id, started_at, last_beat_at, first_doc, last_doc, last_section, ua_family, finalised_at, fennec_state, fennec_activity_id, fennec_dirty, fennec_attempts, fennec_error, last_counted_at, final_at, fennec_next_at, fennec_failing_since, fennec_synced_at) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 2, 1790493300000, 1790493623000, '_home', 'security', 'intro', 'Chrome on Windows', 1790494283000, 'created', 'act_fixture_1', 0, 0, NULL, 1790493623000, NULL, 0, NULL, 1790494283000);
INSERT INTO sessions (id, invitee_id, started_at, last_beat_at, first_doc, last_doc, last_section, ua_family, finalised_at, fennec_state, fennec_activity_id, fennec_dirty, fennec_attempts, fennec_error, last_counted_at, final_at, fennec_next_at, fennec_failing_since, fennec_synced_at) VALUES ('s_1AwhuSiU6Lj1CI83W5bhgg', 2, 1790753483000, 1790753523000, 'references', 'references', 'acme', 'Chrome on Windows', 1790753703000, 'created', 'act_fixture_6', 0, 0, NULL, 1790753523000, 1790753523000, 0, NULL, 1790753703000);
INSERT INTO sessions (id, invitee_id, started_at, last_beat_at, first_doc, last_doc, last_section, ua_family, finalised_at, fennec_state, fennec_activity_id, fennec_dirty, fennec_attempts, fennec_error, last_counted_at, final_at, fennec_next_at, fennec_failing_since, fennec_synced_at) VALUES ('s_VR1RvTu8RRu75g537kk_ZQ', 3, 1790757303000, 1790757363000, '_home', 'for-apex', 'you-asked-for', 'Safari on macOS', 1790758023000, 'skipped', NULL, 1, 0, 'no Fennec contact or deal on this invitee', 1790757363000, NULL, 0, NULL, NULL);
INSERT INTO sessions (id, invitee_id, started_at, last_beat_at, first_doc, last_doc, last_section, ua_family, finalised_at, fennec_state, fennec_activity_id, fennec_dirty, fennec_attempts, fennec_error, last_counted_at, final_at, fennec_next_at, fennec_failing_since, fennec_synced_at) VALUES ('s_PFIEfg0O64WWA-j_r0-mdg', 4, 1790759823000, 1790759828000, '_home', '_home', 'hero', 'Chrome on Windows', 1790760488000, 'skipped', NULL, 1, 0, 'under 10 s of reading: not written to Fennec', 1790759828000, NULL, 0, NULL, NULL);
INSERT INTO sessions (id, invitee_id, started_at, last_beat_at, first_doc, last_doc, last_section, ua_family, finalised_at, fennec_state, fennec_activity_id, fennec_dirty, fennec_attempts, fennec_error, last_counted_at, final_at, fennec_next_at, fennec_failing_since, fennec_synced_at) VALUES ('s_3zNbstJdLw2mIIpiTB9faw', 5, 1790933288000, 1790933370000, '_home', 'for-bramble', 'how-do-you-price', 'Chrome on Windows', 1790934030000, 'created', 'act_fixture_8', 0, 0, NULL, 1790933370000, NULL, 0, NULL, 1790934030000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', '_home', 45, 0.8, 1790406000000, 1790406045000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'who-we-are', 60, 1, 1790406045000, 1790406105000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'what-we-do', 4, 0.3, 1790406105000, 1790406109000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'products', 25, 0.9, 1790406109000, 1790406134000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'paper', 50, 1, 1790406134000, 1790406184000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'how-we-work', 34, 0.7, 1790406184000, 1790406218000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'security-and-data', 20, 0.6, 1790406218000, 1790406238000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', '_privacy', 2, 1, 1790406238000, 1790406240000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', '_home', 75, 1, 1790493300000, 1790493375000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'work-acme', 6, 0.2, 1790493375000, 1790493381000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'paper', 30, 0.5, 1790493381000, 1790493411000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'our-work', 50, 0.9, 1790493531000, 1790493581000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'working-with-us', 31, 1, 1790493581000, 1790493612000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'security', 11, 0.4, 1790493612000, 1790493623000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_1AwhuSiU6Lj1CI83W5bhgg', 'references', 40, 1, 1790753483000, 1790753523000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_VR1RvTu8RRu75g537kk_ZQ', '_home', 15, 0.4, 1790757303000, 1790757318000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_VR1RvTu8RRu75g537kk_ZQ', 'for-apex', 45, 1, 1790757318000, 1790757363000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_PFIEfg0O64WWA-j_r0-mdg', '_home', 5, 0.1, 1790759823000, 1790759828000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_3zNbstJdLw2mIIpiTB9faw', '_home', 30, 1, 1790933288000, 1790933318000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_3zNbstJdLw2mIIpiTB9faw', 'our-work', 12, 1, 1790933318000, 1790933330000);
INSERT INTO doc_reads (session_id, doc, seconds, max_depth, first_at, last_at) VALUES ('s_3zNbstJdLw2mIIpiTB9faw', 'for-bramble', 40, 1, 1790933330000, 1790933370000);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', '_home', 'hero', 30);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', '_home', 'proof', 15);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'who-we-are', 'intro', 12);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'who-we-are', 'what-we-do', 36);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'who-we-are', 'the-company', 12);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'what-we-do', 'intro', 4);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'products', 'intro', 5);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'products', 'the-suite', 20);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'paper', 'intro', 10);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'paper', 'the-terms', 40);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'how-we-work', 'intro', 11);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'how-we-work', 'who-builds-it', 23);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'security-and-data', 'intro', 11);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_WxDoqAvMie4FkNdFzWEIRA', 'security-and-data', 'access', 9);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', '_home', 'hero', 45);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', '_home', 'proof', 30);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'work-acme', 'intro', 3);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'work-acme', 'acme', 3);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'paper', 'intro', 10);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'paper', 'the-terms', 20);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'our-work', 'intro', 10);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'our-work', 'acme', 30);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'our-work', 'what-this-means-for-you', 10);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'working-with-us', 'intro', 6);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'working-with-us', 'who-builds-it', 6);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'working-with-us', 'what-it-costs-and-how-you-pay', 19);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'security', 'intro', 6);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_2F4aGYbR4UMjeVwVx1DH-g', 'security', 'your-access-on-your-terms', 5);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_1AwhuSiU6Lj1CI83W5bhgg', 'references', 'acme', 40);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_VR1RvTu8RRu75g537kk_ZQ', '_home', 'hero', 15);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_VR1RvTu8RRu75g537kk_ZQ', 'for-apex', 'intro', 9);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_VR1RvTu8RRu75g537kk_ZQ', 'for-apex', 'you-asked-for', 27);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_VR1RvTu8RRu75g537kk_ZQ', 'for-apex', 'where-we-would-start', 9);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_PFIEfg0O64WWA-j_r0-mdg', '_home', 'hero', 5);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_3zNbstJdLw2mIIpiTB9faw', '_home', 'hero', 16);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_3zNbstJdLw2mIIpiTB9faw', '_home', 'close', 14);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_3zNbstJdLw2mIIpiTB9faw', 'our-work', 'locked', 12);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_3zNbstJdLw2mIIpiTB9faw', 'for-bramble', 'intro', 8);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_3zNbstJdLw2mIIpiTB9faw', 'for-bramble', 'how-do-you-price', 24);
INSERT INTO section_reads (session_id, doc, section, seconds) VALUES ('s_3zNbstJdLw2mIIpiTB9faw', 'for-bramble', 'next-step', 8);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (1, 1, 's_WxDoqAvMie4FkNdFzWEIRA', 'session', '_home', 1790406000000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (2, 1, 's_WxDoqAvMie4FkNdFzWEIRA', 'view', '_home', 1790406000000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (3, 1, 's_WxDoqAvMie4FkNdFzWEIRA', 'view', 'who-we-are', 1790406045000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (4, 1, 's_WxDoqAvMie4FkNdFzWEIRA', 'view', 'what-we-do', 1790406105000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (5, 1, 's_WxDoqAvMie4FkNdFzWEIRA', 'view', 'products', 1790406109000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (6, 1, 's_WxDoqAvMie4FkNdFzWEIRA', 'view', 'paper', 1790406134000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (7, 1, 's_WxDoqAvMie4FkNdFzWEIRA', 'view', 'how-we-work', 1790406184000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (8, 1, 's_WxDoqAvMie4FkNdFzWEIRA', 'view', 'security-and-data', 1790406218000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (9, 1, 's_WxDoqAvMie4FkNdFzWEIRA', 'view', '_privacy', 1790406238000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (10, 1, 's_WxDoqAvMie4FkNdFzWEIRA', 'pdf', 'paper', 1790406240000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (11, 1, 's_WxDoqAvMie4FkNdFzWEIRA', 'pdf', 'who-we-are', 1790406241000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (12, 1, 's_WxDoqAvMie4FkNdFzWEIRA', 'end', NULL, 1790406900000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (13, 2, 's_2F4aGYbR4UMjeVwVx1DH-g', 'session', '_home', 1790493300000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (14, 2, 's_2F4aGYbR4UMjeVwVx1DH-g', 'view', '_home', 1790493300000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (15, 2, 's_2F4aGYbR4UMjeVwVx1DH-g', 'view', 'work-acme', 1790493375000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (16, 2, 's_2F4aGYbR4UMjeVwVx1DH-g', 'view', 'paper', 1790493381000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (17, 2, 's_2F4aGYbR4UMjeVwVx1DH-g', 'view', 'our-work', 1790493531000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (18, 2, 's_2F4aGYbR4UMjeVwVx1DH-g', 'view', 'working-with-us', 1790493581000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (19, 2, 's_2F4aGYbR4UMjeVwVx1DH-g', 'view', 'security', 1790493612000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (20, 2, 's_2F4aGYbR4UMjeVwVx1DH-g', 'question', 'security', 1790493623000, 'your-access-on-your-terms');
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (21, 2, 's_2F4aGYbR4UMjeVwVx1DH-g', 'pdf', '_deck', 1790493623000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (22, 2, 's_2F4aGYbR4UMjeVwVx1DH-g', 'end', NULL, 1790494283000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (23, 2, 's_1AwhuSiU6Lj1CI83W5bhgg', 'session', 'references', 1790753483000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (24, 2, 's_1AwhuSiU6Lj1CI83W5bhgg', 'view', 'references', 1790753483000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (25, 2, 's_1AwhuSiU6Lj1CI83W5bhgg', 'end', NULL, 1790753703000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (26, 3, 's_VR1RvTu8RRu75g537kk_ZQ', 'session', '_home', 1790757303000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (27, 3, 's_VR1RvTu8RRu75g537kk_ZQ', 'view', '_home', 1790757303000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (28, 3, 's_VR1RvTu8RRu75g537kk_ZQ', 'view', 'for-apex', 1790757318000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (29, 3, 's_VR1RvTu8RRu75g537kk_ZQ', 'end', NULL, 1790758023000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (30, 4, 's_PFIEfg0O64WWA-j_r0-mdg', 'session', '_home', 1790759823000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (31, 4, 's_PFIEfg0O64WWA-j_r0-mdg', 'view', '_home', 1790759823000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (32, 4, 's_PFIEfg0O64WWA-j_r0-mdg', 'end', NULL, 1790760488000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (33, 5, 's_3zNbstJdLw2mIIpiTB9faw', 'session', '_home', 1790933288000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (34, 5, 's_3zNbstJdLw2mIIpiTB9faw', 'view', '_home', 1790933288000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (35, 5, 's_3zNbstJdLw2mIIpiTB9faw', 'view', 'our-work', 1790933318000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (36, 5, 's_3zNbstJdLw2mIIpiTB9faw', 'view', 'for-bramble', 1790933330000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (37, 5, 's_3zNbstJdLw2mIIpiTB9faw', 'pdf', '_deck', 1790933370000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (38, 5, 's_3zNbstJdLw2mIIpiTB9faw', 'question', '_home', 1790933370000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (39, 5, 's_3zNbstJdLw2mIIpiTB9faw', 'end', NULL, 1790934030000, NULL);
INSERT INTO events (id, invitee_id, session_id, kind, doc, at, data) VALUES (40, 5, NULL, 'pdf', '_deck', 1791020430000, NULL);
INSERT INTO questions (id, invitee_id, session_id, doc, section, body, created_at) VALUES (1, 2, 's_2F4aGYbR4UMjeVwVx1DH-g', 'security', 'your-access-on-your-terms', 'Who at Northwind can see our production data, and how is that logged?', 1790493623000);
INSERT INTO questions (id, invitee_id, session_id, doc, section, body, created_at) VALUES (2, 5, 's_3zNbstJdLw2mIIpiTB9faw', '_home', NULL, 'Can we see a reference in the finance sector before we sign?', 1790933370000);
INSERT INTO outbox (id, kind, payload, attempts, last_error, created_at, done_at, next_at, failing_since) VALUES (1, 'slack', '{"text":"*Willem Steyn* (Apex Rigging Technologies) opened the data room for the first time. Details on the data room dashboard."}', 0, NULL, 1790493315000, NULL, 0, NULL);
INSERT INTO outbox (id, kind, payload, attempts, last_error, created_at, done_at, next_at, failing_since) VALUES (2, 'slack', '{"text":"*Willem Steyn* (Apex Rigging Technologies) asked on *Security* › Your access, on your terms:\n>Who at Northwind can see our production data, and how is that logged?\nReply to willem@apex.example."}', 0, NULL, 1790493623000, NULL, 0, NULL);
INSERT INTO outbox (id, kind, payload, attempts, last_error, created_at, done_at, next_at, failing_since) VALUES (3, 'fennec_task', '{"questionId":1}', 0, NULL, 1790493623000, 1790493623000, 0, NULL);
INSERT INTO outbox (id, kind, payload, attempts, last_error, created_at, done_at, next_at, failing_since) VALUES (4, 'slack', '{"text":"*Zia Kruger* (Apex Rigging Technologies) opened the data room for the first time. Details on the data room dashboard."}', 0, NULL, 1790757318000, NULL, 0, NULL);
INSERT INTO outbox (id, kind, payload, attempts, last_error, created_at, done_at, next_at, failing_since) VALUES (5, 'slack', '{"text":"*Thandi Mokoena* (Bramble Holdings) opened the data room for the first time. Details on the data room dashboard."}', 0, NULL, 1790933303000, NULL, 0, NULL);
INSERT INTO outbox (id, kind, payload, attempts, last_error, created_at, done_at, next_at, failing_since) VALUES (6, 'slack', '{"text":"*Thandi Mokoena* (Bramble Holdings) asked on *Room home*:\n>Can we see a reference in the finance sector before we sign?\nReply to thandi@bramble.example."}', 0, NULL, 1790933370000, NULL, 0, NULL);
INSERT INTO outbox (id, kind, payload, attempts, last_error, created_at, done_at, next_at, failing_since) VALUES (7, 'fennec_task', '{"questionId":2}', 0, NULL, 1790933370000, 1790933370000, 0, NULL);
COMMIT;
