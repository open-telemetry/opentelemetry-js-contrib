/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/** A SQL dialect the sanitizer knows how to lex. */
export type SqlDialect = 'postgresql';

export interface SanitizeSqlOptions {
  /**
   * The dialect to lex the statement as. There is no default because dialects
   * disagree about which characters are data and which are structure, so guessing
   * either hides structure or leaks data.
   */
  dialect: SqlDialect;
  /**
   * Maximum length of the returned statement. Scanning stops at the last whole
   * token that fits, so truncation never splits a literal or an identifier. A
   * limit small enough to exclude the first token yields an empty statement.
   *
   * Anything that is not a positive finite number falls back to the default.
   *
   * @default 32768
   */
  maxLength?: number;
}

/**
 * The string that replaces a literal value. The semantic conventions recommend
 * it, and allow a different one where it already has a meaning in the database.
 */
const PLACEHOLDER = '?';

/**
 * Bounds the size of the result when the caller does not, because the length of
 * a statement is otherwise unlimited.
 */
const DEFAULT_MAX_LENGTH = 32 * 1024;

// The patterns below are sticky so that each can be matched at an offset
// without re-slicing the statement. No pattern has nested repetitions, or
// adjacent ones that can match the same characters, so backtracking cannot make
// scanning worse than linear. PostgreSQL admits every non-ASCII character in an
// identifier, hence `\u0080-\uffff`.

/** Whitespace, or a line comment, which ends at either newline character. */
const GAP = /[ \t\n\r\f\v]+|--[^\r\n]*/y;

/**
 * Opening of a single-quoted string, with its optional prefix: `E` for
 * backslash escapes, `U&` for Unicode escapes, `B`/`X` for bit strings.
 */
const STRING_OPENER = /(?:[eEbBxX]|[uU]&)?'/y;

/**
 * Delimiter of a dollar-quoted string: `$$`, or `$tag$` for a tag shaped like
 * an unquoted identifier without the dollar signs. The same delimiter closes
 * the string.
 */
const DOLLAR_QUOTE_DELIMITER =
  /\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/y;

/**
 * An unsigned numeric literal. An exponent marker belongs to the number only
 * when digits follow it; otherwise it starts the next token.
 */
const NUMBER =
  /0[xXoObB][0-9a-fA-F_]*|(?:[0-9][0-9_]*(?:\.[0-9_]*)?|\.[0-9][0-9_]*)(?:[eE][+-]?[0-9][0-9_]*)?/y;

/**
 * An unquoted identifier or keyword, or a `$n` parameter placeholder. `$`
 * continues an identifier, which separates `a$1` from the placeholder `$1`.
 */
const WORD = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*|\$[0-9]+/y;

/** Returns the index just past a match of a sticky `pattern` at `i`, if any. */
function matchEnd(pattern: RegExp, sql: string, i: number): number | undefined {
  pattern.lastIndex = i;
  return pattern.test(sql) ? pattern.lastIndex : undefined;
}

/**
 * Returns the index just past a run delimited by `quote` whose contents begin
 * at `contentsAt`, or undefined if the delimiter is never closed. Doubling the
 * delimiter escapes it rather than ending the run, which is how PostgreSQL
 * spells a literal quote inside both strings and identifiers.
 */
function endOfDelimited(
  sql: string,
  contentsAt: number,
  quote: string,
  backslashEscapes: boolean
): number | undefined {
  // Scanned by hand because a backtracking pattern can settle for ending an
  // unterminated run at an escaped delimiter.
  const n = sql.length;
  let i = contentsAt;
  while (i < n) {
    if (backslashEscapes && sql[i] === '\\') {
      i += 2;
    } else if (sql[i] !== quote) {
      i++;
    } else if (sql[i + 1] === quote) {
      i += 2;
    } else {
      return i + 1;
    }
  }
  return undefined;
}

/**
 * Returns the index of the contents of the segment that continues a string
 * whose previous segment ended at `i`, or undefined if none does. PostgreSQL
 * reads quoted segments as one string when only whitespace and line comments
 * separate them and a newline is among the separators.
 */
function continuedContentsAt(sql: string, i: number): number | undefined {
  let j = i;
  let gapEnd = matchEnd(GAP, sql, j);
  while (gapEnd !== undefined) {
    j = gapEnd;
    gapEnd = matchEnd(GAP, sql, j);
  }
  return sql[j] === "'" && /[\r\n]/.test(sql.slice(i, j)) ? j + 1 : undefined;
}

/**
 * Returns the index just past a string whose contents begin at `contentsAt`.
 * A string that is never closed runs to the end of the input, which is what
 * keeps its contents out of the result.
 */
function endOfString(
  sql: string,
  contentsAt: number,
  backslashEscapes: boolean
): number {
  let segmentAt = contentsAt;
  for (;;) {
    // Continuation segments keep the escape rules the string opened with.
    const end = endOfDelimited(sql, segmentAt, "'", backslashEscapes);
    if (end === undefined) return sql.length;
    const nextSegmentAt = continuedContentsAt(sql, end);
    if (nextSegmentAt === undefined) return end;
    segmentAt = nextSegmentAt;
  }
}

/**
 * Returns the index just past a block comment starting at `i`. A comment that is
 * never closed runs to the end of the input.
 */
function endOfBlockComment(sql: string, i: number): number {
  // Block comments nest in PostgreSQL, so the first closing delimiter does not
  // necessarily end the comment.
  const n = sql.length;
  let depth = 1;
  let j = i + 2;
  while (j < n && depth > 0) {
    if (sql[j] === '/' && sql[j + 1] === '*') {
      depth++;
      j += 2;
    } else if (sql[j] === '*' && sql[j + 1] === '/') {
      depth--;
      j += 2;
    } else {
      j++;
    }
  }
  return j;
}

/**
 * Returns the index just past the literal starting at `i`, or undefined if none
 * starts there. `afterValue` says whether the previous token can end a value.
 */
function endOfLiteral(
  sql: string,
  i: number,
  afterValue: boolean
): number | undefined {
  const contentsAt = matchEnd(STRING_OPENER, sql, i);
  if (contentsAt !== undefined) {
    // Only `E` gives a backslash meaning to the lexer. A `U&` string's escapes
    // are decoded after it has been lexed.
    const backslashEscapes = sql[i] === 'E' || sql[i] === 'e';
    return endOfString(sql, contentsAt, backslashEscapes);
  }

  const bodyAt = matchEnd(DOLLAR_QUOTE_DELIMITER, sql, i);
  if (bodyAt !== undefined) {
    const delimiter = sql.slice(i, bodyAt);
    const closeAt = sql.indexOf(delimiter, bodyAt);
    return closeAt === -1 ? sql.length : closeAt + delimiter.length;
  }

  // PostgreSQL lexes a sign as an operator. It is replaced along with the digits
  // it touches only where it cannot be a binary operator, as in `= -5` but not
  // `amount-5`: keeping a sign reveals little, but dropping an operator changes
  // the structure of the statement.
  const signed = !afterValue && (sql[i] === '-' || sql[i] === '+');
  return matchEnd(NUMBER, sql, signed ? i + 1 : i);
}

function sanitizePostgresql(sql: string, maxLength: number): string {
  // This lexes without parsing: it finds where tokens begin and end, and gives
  // no meaning to how they combine.
  const n = sql.length;
  let out = '';
  let afterGap = false;
  let afterValue = false;
  let i = 0;

  while (i < n) {
    // Comments are dropped rather than kept. A comment can hold a literal of
    // its own, and nothing distinguishes a benign one from a sensitive one.
    const gapEnd = sql.startsWith('/*', i)
      ? endOfBlockComment(sql, i)
      : matchEnd(GAP, sql, i);
    if (gapEnd !== undefined) {
      afterGap = true;
      i = gapEnd;
      continue;
    }

    let token: string;
    let end = endOfLiteral(sql, i, afterValue);
    if (end !== undefined) {
      token = PLACEHOLDER;
      afterValue = true;
    } else if (sql[i] === '"') {
      // Double quotes delimit an identifier, which is kept -- unless it is
      // never closed, when the rest of the input cannot be read as a name.
      end = endOfDelimited(sql, i + 1, '"', false);
      token = end === undefined ? PLACEHOLDER : sql.slice(i, end);
      end ??= n;
      afterValue = true;
    } else {
      const wordEnd = matchEnd(WORD, sql, i);
      end = wordEnd ?? i + 1;
      token = sql.slice(i, end);
      // A keyword is not told apart from a column name: several keywords end a
      // value themselves, and mistaking an operator for a sign would remove it.
      afterValue = wordEnd !== undefined || token === ')' || token === ']';
    }

    // Every token is emitted whole or not at all, which is what makes
    // truncation safe: half a replaced literal never reaches the output.
    if (afterGap && out !== '') token = ` ${token}`;
    if (out.length + token.length > maxLength) break;
    out += token;
    afterGap = false;
    i = end;
  }

  return out;
}

/**
 * Replaces the literal values in a SQL statement with `?`, so that the
 * statement can be recorded as `db.query.text` without carrying data with it.
 *
 * Parameter placeholders and identifiers -- including quoted ones -- are left
 * alone. Neither holds a value, and replacing them would cost the statement the
 * structure that makes it worth recording at all. The keywords `TRUE`, `FALSE`
 * and `NULL` are left alone too, because they are also part of SQL syntax, as in
 * `IS NOT NULL`. Comments are removed, runs of whitespace collapse to a single
 * space, and the result is truncated at `maxLength`.
 *
 * A literal, quoted identifier or comment that is never closed is treated as
 * running to the end of the statement, so none of its contents are returned.
 *
 * @param sql the statement to sanitize
 * @param options the dialect to lex as, and an optional length limit
 * @throws TypeError if `options.dialect` is not a supported dialect
 */
export function sanitizeSql(sql: string, options: SanitizeSqlOptions): string {
  if (options.dialect !== 'postgresql') {
    throw new TypeError(`unsupported SQL dialect: ${options.dialect}`);
  }
  // `NaN` and `Infinity` would disable the limit, because no length compares
  // greater than either, and zero or less would always yield an empty result.
  const { maxLength } = options;
  const limit =
    typeof maxLength === 'number' && Number.isFinite(maxLength) && maxLength > 0
      ? maxLength
      : DEFAULT_MAX_LENGTH;
  return sanitizePostgresql(sql, limit);
}
