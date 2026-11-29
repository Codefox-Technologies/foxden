-- Cape Calls, 0094: the caller intro, per number (Bastian, #cape-calls, 11 Nov 2026: "I'd prefer a regular dial tone as if
-- they are just calling another mobile number").
--
-- `caller_intro` on: as before — the open/closed template's welcome is spoken before the queue, and a waiting caller hears
-- the phone provider's hold music. Off (the default): no welcome, and a waiting caller hears the ringback, the South
-- African double ring an agent hears on her own outbound call, so the call sounds like calling a mobile until it is
-- answered. The menu template's prompt, the closed/no-agents/long-wait messages before voicemail, and the recording
-- notice (Admin → Recording, its own switch) are not part of it.
ALTER TABLE numbers ADD COLUMN caller_intro boolean NOT NULL DEFAULT false;
