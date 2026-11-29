/**
 * Briefings' own card on Settings, Brain (B4): where meetings come from, how long before one its
 * briefing is made, and the folder briefings go under (its own form, under the part's More).
 */
import { CardBody, CardSep } from "@/packages/brand/react/Card";
import { BRIEF_DEFAULTS, briefOptions, MAX_LEAD_MINUTES, MIN_LEAD_MINUTES, orgSwitch, type BrainWords } from "@/lib/brain/settings";
import { env, fennecPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { BriefOptionsForm } from "../BriefMe";
import type { CardParts } from "./types";

export async function BriefCard({ organisationId, words }: { organisationId: string; words: BrainWords }): Promise<CardParts> {
  const options = briefOptions((await orgSwitch(getDb(), organisationId, "brief")).options);
  const paired = !!fennecPeer(env());
  return {
    extra: (
      <>
        <CardSep />
        <CardBody>
          <p>{paired ? `Made ${options.leadMinutes} minutes before each meeting Fennec knows of, and whenever someone asks.` : "Made when someone asks: Fennec is not paired, so no meeting is known ahead."}</p>
        </CardBody>
      </>
    ),
    details: (
      <p>
        {paired
          ? `Before a meeting: Fennec says which meetings are coming up with each company from its people's synced calendars, and its briefing is made ${options.leadMinutes} minutes before.`
          : `Fennec is not paired, so nothing here knows of a meeting: a briefing is made when someone who edits a ${words.space} presses Brief me there, or an agent asks for one.`}{" "}
        {`Each briefing is a page in the ${words.space}, read by everyone who reads it, with the last calls and what changed. What was sent, read and asked is shown live to the people who may see the space's rooms, as each room's Activity is.`}
      </p>
    ),
    moreForm: <BriefOptionsForm leadMinutes={options.leadMinutes} folder={options.folder || BRIEF_DEFAULTS.folder} min={MIN_LEAD_MINUTES} max={MAX_LEAD_MINUTES} space={words.space} />,
  };
}
