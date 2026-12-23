// A fixture, not a default: the suite's sign-in domains have none, and a test that builds its own environment
// needs one to parse.
process.env.ALLOWED_EMAIL_DOMAINS ??= "codefox.ai";
