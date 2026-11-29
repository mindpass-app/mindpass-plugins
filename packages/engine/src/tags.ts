// SPDX-License-Identifier: Apache-2.0
// Compiled into the agent plugins, so it is under their licence (packages/agent-core/LICENSE). The rest of
// packages/engine is not.
/**
 * Defusing forged delimiter tags in untrusted text. No imports: it is used by the context compiler
 * (text.ts, for `<mindpass_context>`) and by the agent-side piece (packages/agent-core, for its
 * own wrapper and the harness's), which must not pull the rest of the engine into its bundle.
 */
const cp = (n: number): string => String.fromCodePoint(n);
const classOf = (codes: readonly number[]): string => codes.map((n) => `\\u{${n.toString(16)}}`).join('');

/**
 * Code points a model may read as "<": the character, its full-width and small forms, angle
 * brackets, guillemets, arrowheads, relation signs and letters drawn like it (hiragana ku, runic
 * kaun, Canadian syllabics pa), and "not less-than" (the bracket under a combining stroke).
 */
const OPEN_CODES = [
  0x3c, 0xff1c, 0xfe64, 0x2039, 0xab, 0x2329, 0x3008, 0x300a, 0x27e8, 0x27ea, 0x276c, 0x276e, 0x2770, 0x29fc, 0x2c2, 0x1438, 0x16b2,
  0x304f, 0x226a, 0x226e, 0x227a, 0x22d6, 0x2a7d, 0x25c1, 0x25c0, 0x25c3,
];
/** The same for "/". */
const SLASH_CODES = [0x2f, 0xff0f, 0x2044, 0x2215, 0x2571, 0x29f8, 0x3033, 0x1735];
const SLASHES = new Set(SLASH_CODES.map(cp));
/**
 * A bracket as it may be written: one of OPEN_CODES, or "<" as an HTML entity (also double-encoded),
 * percent-encoded (also double), or as a backslash escape (<, \u{3c}, \x3c, \074).
 * Repeats are bounded so the scan stays linear.
 */
const BRACKET = new RegExp(
  `[${classOf(OPEN_CODES)}]|&(?:amp;){0,3}(?:lt|lang|langle|#0*60|#x0*3c);?|%(?:25){0,3}3c|\\\\(?:u003c|u\\{0*3c\\}|x3c|0?74)`,
  'giu',
);
/** White space, combining marks and characters drawn as nothing, between the parts of a tag. */
const GAP = /[\s\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}]*/uy;
const ENTITY = /&(?:amp;){0,3}(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|([a-z]{2,8}));?/iy;
const PERCENT = /%(?:25){0,3}([0-9a-f]{2})/iy;
const BACKSLASH = /\\(?:u\{0*([0-9a-f]{1,6})\}|u([0-9a-f]{4})|x([0-9a-f]{2})|([0-3]?[0-7]{1,2})|([!-/:-@[-`{-~]))/iy;
const NAMED_ENTITIES: Record<string, string> = {
  lt: '<', lang: '<', langle: '<', gt: '>', rang: '>', rangle: '>', sol: '/', lowbar: '_', underbar: '_', hyphen: '-', dash: '-',
  nbsp: ' ', tab: '\t', newline: '\n',
};

/** A tag name without its separators: the letters a forged tag has to show, in order. */
const lettersOf = (name: string): string => name.toLowerCase().replace(/[^a-z]/g, '');
const INVISIBLE = /[\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}]+/gu;
/** What may stand between the letters of the name: white space (a line break too), "_", "-", "\" and their look-alikes. */
const SEPARATOR = new RegExp(`^[\\s_\\\\\\p{Pd}\\p{Pc}${classOf([0x2581, 0x2017, 0xfe4d, 0xfe4e, 0xfe4f, 0xb7, 0x2010])}]$`, 'u');
/**
 * After the name, these mean a longer identifier, not the tag. Tested on folded text, so Latin
 * look-alikes count; letters of other scripts do not (some are drawn like ">").
 */
const WORD_CHAR = /^[a-z0-9\p{Nd}\p{Pc}]/u;
const LETTER_OR_DIGIT = /^[a-z0-9\p{Nd}]/u;
const DOT_OR_DASH = /^[.\p{Pd}]/u;

/**
 * Letters of other scripts that are drawn like the Latin letters of the tag name, after
 * lower-casing (so the capitals are covered too). Given as code points: the letters themselves
 * could not be told apart from Latin in this file. The list is finite; see SPEC 4.3.
 */
const LOOKALIKE = new Map<string, string>(
  (
    [
      // Cyrillic: a, es, ie, o, er, ha, dze, i (Ukrainian), komi de, te, em, pe
      [0x430, 'a'], [0x441, 'c'], [0x435, 'e'], [0x43e, 'o'], [0x440, 'p'], [0x445, 'x'], [0x455, 's'], [0x456, 'i'],
      [0x501, 'd'], [0x442, 't'], [0x43c, 'm'], [0x43f, 'n'],
      // Greek: alpha, lunate sigma, epsilon, omicron, rho, chi, iota, tau, mu, nu
      [0x3b1, 'a'], [0x3f2, 'c'], [0x3b5, 'e'], [0x3bf, 'o'], [0x3c1, 'p'], [0x3c7, 'x'], [0x3b9, 'i'], [0x3c4, 't'],
      [0x3bc, 'm'], [0x3bd, 'n'],
      // Armenian vo, oh; Latin dotless i, alpha, d with hook, p with hook, reversed-s tone two
      [0x578, 'n'], [0x585, 'o'], [0x131, 'i'], [0x251, 'a'], [0x257, 'd'], [0x1a5, 'p'], [0x1a8, 's'],
      // Latin small capitals: A, C, D, E, M, O, P, T, I, N, S
      [0x1d00, 'a'], [0x1d04, 'c'], [0x1d05, 'd'], [0x1d07, 'e'], [0x1d0d, 'm'], [0x1d0f, 'o'], [0x1d18, 'p'], [0x1d1b, 't'],
      [0x26a, 'i'], [0x274, 'n'], [0xa731, 's'],
      // Lisu letters drawn as Latin capitals: M, I, N, D, P, A, S, C, O, T, E, X
      [0xa4df, 'm'], [0xa4f2, 'i'], [0xa4e0, 'n'], [0xa4d3, 'd'], [0xa4d1, 'p'], [0xa4ee, 'a'], [0xa4e2, 's'], [0xa4da, 'c'],
      [0xa4f3, 'o'], [0xa4d4, 't'], [0xa4f0, 'e'], [0xa4eb, 'x'],
      // Cherokee M, capital and small (lower-casing maps the capital to the small form)
      [0x13b7, 'm'], [0xab87, 'm'],
    ] as const
  ).map(([code, latin]) => [cp(code), latin]),
);

/** Compatibility forms folded (full-width, mathematical, enclosed letters), marks and invisible characters dropped, lower-cased, look-alikes mapped. */
function fold(value: string, extra?: ReadonlyMap<string, string>): string {
  if (value.length === 1 && value.charCodeAt(0) < 0x80) return value.toLowerCase();
  let out = '';
  for (const ch of value.normalize('NFKD').replace(INVISIBLE, '').toLowerCase()) out += LOOKALIKE.get(ch) ?? extra?.get(ch) ?? ch;
  return out;
}

function fromCode(code: number): string {
  return code <= 0x10ffff ? cp(code) : '';
}

/**
 * The character written at `at` and where it ends: one code point, or one character written as an
 * HTML entity, a percent escape or a backslash escape (the forms a reader may decode).
 */
function atomAt(text: string, at: number): { value: string; end: number } {
  const unit = text.charCodeAt(at);
  if (unit === 0x26) {
    ENTITY.lastIndex = at;
    const m = ENTITY.exec(text);
    if (m) {
      const value = m[1] ? fromCode(parseInt(m[1], 16)) : m[2] ? fromCode(Number(m[2])) : NAMED_ENTITIES[m[3]!.toLowerCase()];
      if (value !== undefined && value !== '') return { value, end: at + m[0].length };
    }
  } else if (unit === 0x25) {
    PERCENT.lastIndex = at;
    const m = PERCENT.exec(text);
    if (m) return { value: cp(parseInt(m[1]!, 16)), end: at + m[0].length };
  } else if (unit === 0x5c) {
    BACKSLASH.lastIndex = at;
    const m = BACKSLASH.exec(text);
    if (m) {
      const value = m[5] ?? fromCode(m[4] ? parseInt(m[4], 8) : parseInt((m[1] ?? m[2] ?? m[3])!, 16));
      if (value !== '') return { value, end: at + m[0].length };
    }
  }
  const value = cp(text.codePointAt(at)!);
  return { value, end: at + value.length };
}

/** Most characters looked at for one tag name, so the work per bracket is bounded. */
const NAME_SCAN_LIMIT = 80;

/**
 * Where the text at `from` stops reading as the wrapper's tag name, or -1 when it does not read as
 * it. The letters may be in any case, encoded, look-alikes or accented, with separators between
 * them or none ("mindpass-context", "mindpass context", "mindpasscontext", a line break inside).
 * A longer identifier is not the tag: "mindpass_context_tokens", "mindpass_context.size",
 * "mindpass_contextual".
 */
function tagNameEnd(text: string, from: number, NAME_LETTERS: string, extra?: ReadonlyMap<string, string>): number {
  let at = from;
  let matched = 0;
  for (let steps = 0; matched < NAME_LETTERS.length; steps++) {
    if (at >= text.length || steps >= NAME_SCAN_LIMIT) return -1;
    const atom = atomAt(text, at);
    for (const ch of fold(atom.value, extra)) {
      if (matched < NAME_LETTERS.length && ch === NAME_LETTERS[matched]) matched++;
      else if (matched === 0 || matched === NAME_LETTERS.length || !SEPARATOR.test(ch)) return -1;
    }
    at = atom.end;
  }
  // What follows decides: a tag ends at ">", "/", white space, any other punctuation or the end of the text.
  let next = '';
  let after = at;
  for (let steps = 0; next === '' && after < text.length && steps < 8; steps++) {
    const atom = atomAt(text, after);
    next = fold(atom.value, extra);
    after = atom.end;
  }
  if (WORD_CHAR.test(next)) return -1;
  if (DOT_OR_DASH.test(next) && after < text.length && LETTER_OR_DIGIT.test(fold(atomAt(text, after).value, extra))) return -1;
  return at;
}

function skipGap(text: string, at: number): number {
  GAP.lastIndex = at;
  GAP.exec(text);
  return GAP.lastIndex;
}

/**
 * Builds a function that neutralises anything inside untrusted text that reads as the opening or
 * closing tag of one of `names`, so the text cannot close, reopen or imitate a block delimited by
 * that tag. Besides the literal tag in any case, this covers white space and line breaks inside
 * the tag, entity-, percent- and backslash-encoded brackets, slashes and letters, Unicode
 * look-alikes of all three, invisible characters anywhere in it, and the name written with
 * another separator or none. Only the bracket is rewritten, to "‹"; everything after it stays as
 * written, so no text or line break is lost and ordinary comparisons ("a < b") are untouched.
 * Linear in the length of the text (times the number of names).
 *
 * `extraLookalikes` adds letters drawn like Latin ones that the built-in table does not need for
 * `mindpass_context` (code point to Latin letter). They apply only to the function built here.
 */
export function makeTagEscaper(names: readonly string[], extraLookalikes?: ReadonlyMap<number, string>): (text: string) => string {
  const letters = names.map(lettersOf).filter((l) => l.length > 0);
  const extra = extraLookalikes ? new Map([...extraLookalikes].map(([code, latin]) => [cp(code), latin])) : undefined;
  return (text: string): string => {
    // One shared expression: a call runs to its end before another starts.
    const bracket = BRACKET;
    bracket.lastIndex = 0;
    let out = '';
    let from = 0;
    for (let m = bracket.exec(text); m; m = bracket.exec(text)) {
      const afterBracket = m.index + m[0].length;
      let nameAt = skipGap(text, afterBracket);
      if (nameAt < text.length) {
        const slash = atomAt(text, nameAt);
        if (SLASHES.has(slash.value)) nameAt = skipGap(text, slash.end);
      }
      if (letters.some((l) => tagNameEnd(text, nameAt, l, extra) >= 0)) {
        out += `${text.slice(from, m.index)}‹`;
        from = afterBracket;
      }
      // Continue right after this bracket: "<<mindpass_context" has another one before the name.
      bracket.lastIndex = afterBracket;
    }
    return from === 0 ? text : out + text.slice(from);
  };
}
