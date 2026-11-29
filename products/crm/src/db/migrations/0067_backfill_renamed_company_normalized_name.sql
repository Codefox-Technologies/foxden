-- Repair `normalized_name` on companies that were renamed.
--
-- Renaming a company shipped in #411 and `updateCompany` only ever wrote `name`.
-- That column is otherwise written once, on insert, by `findOrCreateCompany` —
-- so every company renamed since 26 August kept the normalized form of its OLD
-- name, and every dedup path that reads the column stopped finding it:
-- `findCompanyByNormalizedName`, the four-layer duplicate matcher behind lead
-- import, and the CSV importer.
--
-- The code fix stops new ones. This repairs the rows already wrong, because a
-- stale key is invisible until someone imports a list and gets a duplicate.
--
-- The expression below is `normalizeCompanyName` (src/common/normalize.ts)
-- transcribed to SQL: lowercase, drop the legal-form suffixes, collapse every
-- run of non-alphanumerics to one space, trim, and treat empty as NULL. It was
-- not trusted to be equivalent — it was checked against the TypeScript over a
-- corpus of the real company names plus the punctuation, accent, suffix and
-- empty-result edge cases, and both agree on every row. `\y` is Postgres's word
-- boundary (JavaScript's `\b`), and `[^[:alnum:]]` is Unicode-aware under a
-- UTF-8 collation, which is what `\p{L}\p{N}` needs.
--
-- `IS DISTINCT FROM` so NULL-vs-value counts as a difference and a row that is
-- already correct is not rewritten.
UPDATE companies
SET normalized_name = NULLIF(
      btrim(
        regexp_replace(
          regexp_replace(
            lower(btrim(name)),
            '\y(fzco|fze|fzc|dmcc|sarl|eurl|spa|sas|sa|inc|llc|ltd|gmbh)\y\.?',
            '',
            'g'
          ),
          '[^[:alnum:]]+',
          ' ',
          'g'
        )
      ),
      ''
    )
WHERE normalized_name IS DISTINCT FROM NULLIF(
      btrim(
        regexp_replace(
          regexp_replace(
            lower(btrim(name)),
            '\y(fzco|fze|fzc|dmcc|sarl|eurl|spa|sas|sa|inc|llc|ltd|gmbh)\y\.?',
            '',
            'g'
          ),
          '[^[:alnum:]]+',
          ' ',
          'g'
        )
      ),
      ''
    );
