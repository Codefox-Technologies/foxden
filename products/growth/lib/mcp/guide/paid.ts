/** The line is at most 100 characters; the guide at most 1,500, starting with the area's name and a colon. */
export const PAID_LINE = "who may be sent to ad platforms; audiences and conversions through Zernio";
export const PAID_GUIDE =
  "Ads: by default everyone who has not said no to ads may be sent to an ad platform (get_ads_settings: the rule, its narrowing settings, the question). " +
  "get_ads_permission reads a contact's answer; record_ads_no records a no. A tool never records a yes: it is the person's own, or a person records it on the contact's page. " +
  "update_ads_settings may narrow who is sent, never widen it. " +
  "Ad accounts are reached through Zernio: list_ad_accounts says which are connected; a person connects them on screen, never a tool. " +
  "create_ad_audience drafts an audience from a segment; preview_ad_audience and get_ad_audience count who goes and why the rest do not. " +
  "create_ad_conversion drafts a conversion counting sign-ups or won deals, told to the places list_ad_conversion_targets names; list_ad_conversion_events says what each platform was told. A draft sends nothing. " +
  "start_ad_audience, resume_ad_audience, start_ad_conversion, resume_ad_conversion and send_past_ad_conversions always wait for a person who can manage the app, whatever the hold switch says; get_ad_audience and get_ad_conversion show a send-back reason. Pausing is never held. People a tool changed wait for a person to let them in. " +
  "A live audience syncs daily (sync_ad_audience_now: sooner); a no or Do not mail leaves every list within minutes. remove_ad_audience (with confirm) deletes the lists. " +
  "get_ad_spend: what each account spent, in its own currency, never added across accounts.";
export const PAID_TITLE = "ad audiences, conversions and spend";
