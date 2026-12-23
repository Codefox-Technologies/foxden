/** The line is at most 100 characters; the guide at most 1,500, starting "Languages: ". */
export const LANGUAGES_LINE = "translations of pages, posts, emails";
export const LANGUAGES_GUIDE =
  "Languages: the company writes in a default language and may turn others on (list_languages, set_languages; at most 8; " +
  "a language anything is written in cannot be turned off). Not the app's own screens: those are the suite's. A contact's " +
  "language is only what they, their sign-up or a person said (update_contact's language), never a guess from a name or " +
  "an address; one who never said gets the default. A page's or a post's translation is a page or post of its own " +
  "(create_page_translation, create_post_translation; get_page and list_post_translations show the group and what is " +
  "stale), published by the ordinary ask. A browser asking for a live translation's language is sent there once from the " +
  "base. A campaign's translations are rows beside it (get_campaign_translations, set_campaign_translation, " +
  "remove_campaign_translation): only a person marks one ready, and only ready ones ride, frozen when the campaign starts; " +
  "each reader then gets their own language's email, else the base. A journey email's translations work the same, per step " +
  "(get_journey_translations, set_journey_translation, remove_journey_translation), frozen when the journey is published. " +
  "Nothing is translated at send. draft_translation asks " +
  "the studio for a translation that changes only words, for a person to read, and is refused while the app's AI is off. " +
  "get_footer_words and set_footer_words hold the words under every email in each language; the name and address never " +
  "change.";
export const LANGUAGES_TITLE = "the company's languages and translations";
