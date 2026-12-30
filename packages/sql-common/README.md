# Common Utils for OpenTelemetry SQL packages

This is an internal utils package used for the different SQL instrumentations:

1. mysql2
2. pg

## Exports

- `buildTraceparent(span)` — the W3C `traceparent` string for a span.
- `addSqlCommenterComment(span, query)` — appends a
  [sqlcommenter](https://google.github.io/sqlcommenter/spec/) comment to a query.
- `sanitizeSql(sql, { dialect, maxLength })` — replaces the literals in a SQL
  statement with `?`, for use as `db.query.text`. Its options are typed as
  `SanitizeSqlOptions` and `SqlDialect`, both exported alongside it.

### `sanitizeSql`

A single-pass, dependency-free lexer. It replaces string, numeric, bit-string
and dollar-quoted literals with `?`, drops `--` and (nestable) `/* */` comments,
collapses runs of whitespace, and preserves identifiers — including `"quoted"`
ones — `$n` parameter placeholders, and the keywords `TRUE`, `FALSE` and `NULL`.
Output is truncated at `maxLength` (default 32768) at a token boundary, so a
replaced value is never cut in half.

PostgreSQL spells some operators with a question mark as well — `?`, `?|` and
`?&` on jsonb among them — so a `?` in the output does not on its own mean a
value was replaced there. The semantic conventions recommend `?` as the
placeholder, and allow a different one where `?` already has a meaning in the
database. It is kept here so that the output is consistent across databases.

`dialect` is required and only `'postgresql'` is implemented. There is no
default because the rules differ in ways that decide whether characters are
data or structure: in PostgreSQL `"..."` is an identifier, while in MySQL's
default `sql_mode` it is a string literal.

`IN (...)` lists are deliberately not collapsed to `IN (?)`, which the semantic
conventions allow but do not require. Collapsing would shorten the text and lower
its cardinality, but it would also hide pathologically large lists.
