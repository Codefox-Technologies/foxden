// A fixture for the unit tests, not a default: the suite's sign-in domains have none (@codefox/shared/env
// signInDomainsShape), and a test that builds its own environment still needs one to parse. The value is the one
// the tests ran on while codefox.ai was the default, so no test's meaning changed with it.
process.env.ALLOWED_EMAIL_DOMAINS ??= "codefox.ai";
