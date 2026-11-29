// English function words carry no evidence: a chunk dense in them is no more
// relevant, and a question made only of them retrieves nothing. "am" and "us"
// stay terms (opening hours; a place as often as a pronoun); "it" is dropped
// because nearly every chunk holds it and "IT" questions carry other words.
export const STOPWORDS = new Set("a about after all also an and any are as at be been being before but by can could did do does doing done for from had has have having he her here hers him his how i if in into is it its just me more most my no nor not of off on once only or other our ours out over own please she should so some such than that the their theirs them then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours".split(" "));
