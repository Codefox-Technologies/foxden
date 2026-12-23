/** The line is at most 100 characters; the guide at most 1,500, starting "Compliance: ". */
export const COMPLIANCE_LINE = "a person's data found, exported, stopped or erased";
export const COMPLIANCE_GUIDE =
  "Compliance: a person's request about their data. find_person_data (their email address, and handles such as bluesky:ana.bsky.social) answers each section with counts, what left the app, and a fingerprint; " +
  "export_person_data reads one section's rows a page at a time by the ref find_person_data answered, never the address. stop_person_data stops mailing, joining visits, ads or listening at once, never held. " +
  "erase_person_data only asks, bound to the fingerprint: an erase always waits for a person to press Erase on the person's page (list_waiting, kind person_erase). Never put a person's address anywhere but these tools' arguments. " +
  "get_privacy_words answers the words on visits for the company's privacy notice; list_activity with about compliance reads the record. How long things are kept and who may be sent to an ad platform are on Settings, Privacy.";
export const COMPLIANCE_TITLE = "people's requests about their data";
