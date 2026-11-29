// SPDX-License-Identifier: Apache-2.0
// Compiled into the agent plugins, so it is under their licence (packages/agent-core/LICENSE). The rest of
// packages/engine is not.
/**
 * Sensitive-content detector. Pure and deterministic: no model call, no network.
 *
 * Each kind of hit belongs to one confidence tier, and the tier decides what a caller does:
 * - `secret`           high confidence. Interactive saves warn and need one extra tick; a write
 *                      with no approval step (a third-party handoff) is refused.
 * - `personal-strong`  medium confidence, validated by a checksum or by nearby context.
 * - `personal-weak`    low confidence, common in ordinary notes (emails, phone numbers).
 * - `instruction`      low confidence: text that reads as addressed to an AI. Hygiene only,
 *                      never a security boundary.
 *
 * A hit carries positions and a kind, never the matched text, so callers cannot log the secret
 * by logging the hit.
 *
 * How it stays safe to run anywhere (browser, Worker, desktop):
 * - Every regular expression is a cheap anchor: a literal prefix or a bounded character class,
 *   with no repetition inside a repeated group and no unbounded quantifier. The longest text
 *   one expression can consume is far below `SENSITIVE_OVERLAP_CHARS`. They are built on first
 *   use, so importing this module costs nothing.
 * - Everything that needs judgement (Luhn, mod-97, ID check digit, keyword proximity, value
 *   shape, where a key block ends) is plain code that walks forward a bounded distance, or over
 *   a run that no other candidate shares, so the total work is linear in the input.
 * - Long input is cut into windows of `SENSITIVE_CHUNK_CHARS`. A candidate is tried at every
 *   position exactly once, in the window that owns that position, so a hit that crosses a
 *   window edge is found once and offsets are relative to the whole input.
 *
 * The detector reduces accidents. It does not guarantee that no secret, personal detail or
 * planted instruction gets through: a paraphrase, another language, an unknown key format or an
 * instruction split across several items all pass.
 */
export const SENSITIVE_TIERS = ['secret', 'personal-strong', 'personal-weak', 'instruction'] as const;
export type SensitiveTier = (typeof SENSITIVE_TIERS)[number];

export interface SensitiveHit {
  /** Stable machine name of what matched, for example `private_key` or `card_number`. */
  kind: string;
  tier: SensitiveTier;
  /** UTF-16 offsets into the input, end exclusive. */
  start: number;
  end: number;
}

/** Longest input scanned in one call. Longer text is scanned in overlapping chunks by `findSensitive`. */
export const SENSITIVE_CHUNK_CHARS = 16_000;

/**
 * How far consecutive chunks overlap. No expression consumes more than a few hundred characters,
 * so a candidate that starts in the last characters of a chunk's own range is still matched whole.
 */
export const SENSITIVE_OVERLAP_CHARS = 1_024;

/** Every kind `findSensitive` can report, with its tier. */
export const SENSITIVE_KINDS = {
  private_key: 'secret',
  aws_access_key: 'secret',
  github_token: 'secret',
  slack_token: 'secret',
  stripe_key: 'secret',
  openai_key: 'secret',
  anthropic_key: 'secret',
  google_api_key: 'secret',
  gitlab_token: 'secret',
  npm_token: 'secret',
  sendgrid_key: 'secret',
  huggingface_token: 'secret',
  pypi_token: 'secret',
  digitalocean_token: 'secret',
  shopify_token: 'secret',
  docker_token: 'secret',
  openrouter_key: 'secret',
  groq_key: 'secret',
  xai_key: 'secret',
  replicate_token: 'secret',
  perplexity_key: 'secret',
  notion_token: 'secret',
  supabase_key: 'secret',
  linear_key: 'secret',
  telegram_bot_token: 'secret',
  azure_storage_key: 'secret',
  discord_webhook: 'secret',
  jwt: 'secret',
  url_credentials: 'secret',
  auth_header: 'secret',
  secret_assignment: 'secret',
  card_number: 'personal-strong',
  iban: 'personal-strong',
  israeli_id: 'personal-strong',
  us_ssn: 'personal-strong',
  email: 'personal-weak',
  phone: 'personal-weak',
  ai_instruction: 'instruction',
  ai_markup: 'instruction',
  base64_run: 'instruction',
} as const satisfies Record<string, SensitiveTier>;
export type SensitiveKind = keyof typeof SENSITIVE_KINDS;

/**
 * The `secret` tier has two precision classes.
 *
 * A PRECISE kind has a shape that identifies a credential on its own: a private-key block, a key
 * or token with a vendor's prefix, a JWT, credentials in a URL, an `Authorization` header. A
 * write that nobody reviews (a third-party handoff) is refused when it has one.
 *
 * `secret_assignment` is the one HEURISTIC kind: a value written after `password`, `token`,
 * `API key` and similar. It is tuned to find real passwords, so it also fires on some ordinary
 * writing. It warns and asks for the tick like any secret, but it never refuses a write on its
 * own: an unreviewed write with only this kind is held for the owner instead.
 */
export const SECRET_PRECISE_KINDS: ReadonlySet<string> = new Set(
  (Object.keys(SENSITIVE_KINDS) as SensitiveKind[]).filter((k) => SENSITIVE_KINDS[k] === 'secret' && k !== 'secret_assignment'),
);

/** Context before each chunk, so a look-behind at the chunk's first owned position sees real text. */
const LEAD = 8;
const STEP = SENSITIVE_CHUNK_CHARS - SENSITIVE_OVERLAP_CHARS - LEAD;

/** When two hits overlap, the lower number wins. */
const PRIORITY: Record<SensitiveTier, number> = { secret: 0, 'personal-strong': 1, instruction: 2, 'personal-weak': 3 };

/* ---------- character helpers (code units, no regex) ---------- */

const isDigit = (c: number) => c >= 48 && c <= 57;
const isUpper = (c: number) => c >= 65 && c <= 90;
const isLower = (c: number) => c >= 97 && c <= 122;
const isLetter = (c: number) => isUpper(c) || isLower(c);
const isAlnum = (c: number) => isDigit(c) || isLetter(c);
const isHex = (c: number) => isDigit(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13 || c === 0xa0;
/** Standard base64 alphabet, with padding. */
const isB64Std = (c: number) => isAlnum(c) || c === 43 || c === 47 || c === 61;
/** Base64 and base64url alphabets, without padding. */
const isB64 = (c: number) => isAlnum(c) || c === 43 || c === 47 || c === 45 || c === 95;
const isB64Url = (c: number) => isAlnum(c) || c === 45 || c === 95;
/** NaN (past either end of the text) counts as "not alphanumeric". */
const at = (text: string, i: number) => text.charCodeAt(i);

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/* ---------- validators: (text, start, end of the anchor) -> end of the hit, or -1 ---------- */

type Check = (text: string, start: number, end: number, state: ScanState) => number;

interface ScanState {
  /** Position of the next `-----END ` at or after the last private-key header; -1 when there is none. */
  pemEnd: number;
  /** The same for the `Private-MAC:` line that ends a PuTTY key. */
  puttyEnd: number;
  /**
   * Per assignment rule: where the last value that was read as one run ended. A key name inside
   * that run (`pwd:pwd:pwd:…`) is part of it, not a new assignment, so candidates that start
   * before this point are skipped and a page of dense key names is read once, not 256 times.
   */
  skip: [number, number, number];
  /** Per assignment rule, for table rows: how far lines have been read, and the first visible character of the current line. */
  lineRead: [number, number, number];
  lineFirst: [number, number, number];
}

interface Rule {
  kind: SensitiveKind;
  /** Global; tried at every position. Must stay far shorter than SENSITIVE_OVERLAP_CHARS. */
  re: RegExp;
  check?: Check;
}

/**
 * Where a key with a vendor prefix may start: after anything that is not a letter or digit
 * (so `prod-ghp_…`, `_ghp_…_` and `*ghp_…*` count), or straight after an escape that ends in a
 * letter or digit: a JSON-escaped `\n`, `\r`, `\t`, or a percent-escape such as `%0A`.
 */
function tokenStart(text: string, start: number): boolean {
  const prev = at(text, start - 1);
  if (!isAlnum(prev)) return true;
  if (at(text, start - 2) === 92 && (prev === 110 || prev === 114 || prev === 116)) return true;
  return at(text, start - 3) === 37 && isHex(prev) && isHex(at(text, start - 2));
}

/** Marks of a documentation value. The last one is the test key printed throughout Stripe's documentation. */
const STAND_INS = ['example', 'xxxx', 'placeholder', 'redacted', 'your', 'sample', 'dummy', 'changeme', '0000000000', '1234567890', 'abcdef', '4ec39hqlyjwdarjtt1zdp7dc'];
const VARIETY_WINDOW = 24;
const VARIETY_MIN = 6;

/** A documentation stand-in with a real prefix: `ghp_xxxxxxxx…`, AWS's `AKIA…EXAMPLE`, one character repeated. */
function isStandInToken(text: string, start: number, end: number): boolean {
  const lower = text.slice(start, end).toLowerCase();
  for (const w of STAND_INS) if (lower.includes(w)) return true;
  const seen = new Set<number>();
  for (let i = Math.max(start, end - VARIETY_WINDOW); i < end; i++) seen.add(at(text, i));
  return seen.size < VARIETY_MIN;
}

/** A key with a vendor prefix: a legitimate start, and not a stand-in. */
const vendorKey: Check = (text, start, end) => (tokenStart(text, start) && !isStandInToken(text, start, end) ? end : -1);

/** As `vendorKey`, and the key must contain a digit: rules out prose that shares a prefix, such as `sk-` in a slug. */
const vendorKeyWithDigit: Check = (text, start, end) => {
  // The cheap test first: a page of a bare prefix has no digit and is turned away here.
  let digit = false;
  for (let i = start; i < end && !digit; i++) digit = isDigit(at(text, i));
  return digit ? vendorKey(text, start, end, NO_STATE) : -1;
};
const NO_STATE: ScanState = { pemEnd: -1, puttyEnd: -1, skip: [0, 0, 0], lineRead: [0, 0, 0], lineFirst: [-1, -1, -1] };

const PEM_MAX = 32_768;
const PEM_BODY_WITHIN = 256;
const PEM_BODY_RUN = 24;
const PEM_ARMOR_HEADERS = ['Proc-Type:', 'DEK-Info:', 'Version:', 'Comment:'];
/**
 * A header, then key material straight after it: across line breaks (real or JSON-escaped), or
 * after the armor lines an encrypted or PGP key carries. A header quoted in prose is not a key.
 */
const privateKeyBlock: Check = (text, start, end, state) => {
  let i = end;
  for (let skipped = 0; skipped < 8; skipped++) {
    if (isSpace(at(text, i))) i++;
    else if (at(text, i) === 92 && (at(text, i + 1) === 110 || at(text, i + 1) === 114)) i += 2;
    else break;
  }
  let run = 0;
  if (PEM_ARMOR_HEADERS.some((h) => text.startsWith(h, i))) {
    const bodyStop = Math.min(text.length, i + PEM_BODY_WITHIN);
    for (; i < bodyStop && run < PEM_BODY_RUN; i++) run = isB64Std(at(text, i)) ? run + 1 : 0;
  } else {
    while (run < PEM_BODY_RUN && isB64Std(at(text, i + run))) run++;
  }
  if (run < PEM_BODY_RUN) return -1;
  // The hit covers the key itself, so the tick signature changes when the body does.
  if (state.pemEnd !== -1 && state.pemEnd < end) state.pemEnd = text.indexOf('-----END ', end);
  const close = state.pemEnd;
  if (close !== -1 && close - start <= PEM_MAX) {
    const tail = text.slice(close + 9, close + 9 + 60).indexOf('-----');
    return tail !== -1 ? close + 9 + tail + 5 : close + 9;
  }
  // No end line: the body as far as it runs (base64, line breaks real or escaped), within the cap.
  // A space or a blank line ends it: key lines have neither.
  const bodyStop = Math.min(text.length, start + PEM_MAX);
  let last = i;
  for (; i < bodyStop; i++) {
    const c = at(text, i);
    if (isB64Std(c)) last = i + 1;
    else if (c === 92) continue;
    else if ((c !== 10 && c !== 13) || at(text, i + 1) === 10 || (c === 10 && at(text, i + 1) === 13)) break;
  }
  return last;
};

const PUTTY_MAX = 16_384;
const PUTTY_WINDOW = 2_048;
/** A PuTTY key file: its second line is `Encryption:`, and it ends with a `Private-MAC:` line. */
const puttyKey: Check = (text, start, end, state) => {
  if (!text.slice(end, end + 100).includes('Encryption:')) return -1;
  if (state.puttyEnd !== -1 && state.puttyEnd < end) state.puttyEnd = text.indexOf('Private-MAC:', end);
  const mac = state.puttyEnd;
  if (mac === -1 || mac - start > PUTTY_MAX) return Math.min(text.length, end + PUTTY_WINDOW);
  let i = mac + 12;
  const lineStop = Math.min(text.length, i + 100);
  while (i < lineStop && at(text, i) !== 10 && at(text, i) !== 13) i++;
  return i;
};

const JWT_SIGNATURE_MIN = 16;
/** How the payload of the sample token on jwt.io starts (`"sub":"1234567890","name":"John Doe"`): it is in every tutorial. */
const JWT_IO_SAMPLE_PAYLOAD = 'eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIi';
/**
 * `eyJ` at the start of a base64url run was matched. A JWT is header `.` payload `.` signature,
 * where the payload also starts with `eyJ`. The walks have no cap: only one candidate starts in
 * a run, so each character is visited once, and a JWT of any size is reported as a JWT.
 */
const jwt: Check = (text, start) => {
  let i = start;
  while (isB64Url(at(text, i))) i++;
  if (at(text, i) !== 46 || at(text, i + 1) !== 101 || at(text, i + 2) !== 121 || at(text, i + 3) !== 74) return -1;
  i++;
  const payload = i;
  if (text.startsWith(JWT_IO_SAMPLE_PAYLOAD, payload)) return -1;
  while (isB64Url(at(text, i))) i++;
  if (i - payload < 9 || at(text, i) !== 46) return -1;
  i++;
  const signature = i;
  while (isB64Url(at(text, i))) i++;
  return i - signature >= JWT_SIGNATURE_MIN ? i : -1;
};

const PLACEHOLDERS = new Set([
  'null', 'none', 'nil', 'undefined', 'true', 'false', 'changeme', 'change_me', 'change-me', 'example', 'password', 'passwd',
  'secret', 'token', 'redacted', 'removed', 'hidden', 'placeholder', 'string', 'required', 'optional', 'unknown', 'default',
  'empty', 'yourpassword', 'mypassword', 'apikey', 'api_key', 'api-key', 'secretkey', 'secret_key', 'access_token',
]);

/** A stand-in rather than a real value: `********`, `<your key>`, `${DB_PASS}`, `xxxxxxxx`, `changeme`. */
function isPlaceholder(value: string): boolean {
  const v = value.toLowerCase();
  if (PLACEHOLDERS.has(v)) return true;
  const first = v.charCodeAt(0);
  // < { [ $ %  open a template or a variable reference.
  if (first === 60 || first === 123 || first === 91 || first === 36 || first === 37) return true;
  if (v.startsWith('your') || v.startsWith('my_') || v.startsWith('my-')) return true;
  if (v.includes('****') || v.includes('xxxx') || v.includes('....') || v.includes('••••') || v.includes('example')) return true;
  let same = true;
  for (let i = 1; i < v.length; i++) if (v.charCodeAt(i) !== first) same = false;
  return same;
}

/** A link or a file path where the secret lives, not the secret: `https://…`, `/etc/ssl/key.pem`, `~/.ssh/id_rsa`. */
function isReference(value: string): boolean {
  const first = value.charCodeAt(0);
  if (first === 47 || first === 46 || first === 126 || value.includes('://')) return true;
  return NOT_A_VALUE.test(value);
}

/**
 * Whole values that are something else: a password manager's name, a YAML or CloudFormation tag
 * (`!secret name`, `!GetAtt`), an ISO date-time, a variable named after a secret (`oauth2Token`,
 * `token0`), an elided value (`abc123...`), a pull-request or issue reference (`PR#4521`), a
 * code point (`U+200B`). Each alternative is anchored and has no repetition inside a repetition.
 */
const NOT_A_VALUE =
  /^(?:1password.*|![A-Za-z]+|\d{4}-\d{2}-\d{2}[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?|[a-z][A-Za-z0-9]*(?:Token|Secret|Key|Password)\d*|(?:token|tok|secret|key|pw|pass)\d{1,4}|.*\.\.\.?|[A-Za-z]{1,8}#\d+|U\+[0-9A-Fa-f]{4,6})$/i;
/** A status or error code, or a ticker with an amount: `HTTP401`, `ERR1001`, `SHIB1000`. Not read after a password word. */
const CODE_LIKE = /^[A-Z]{2,8}\d{1,5}$/;
/** Names of algorithms, encodings and types: what follows `password:` or `token:` in documentation and code. */
const ALGORITHM_OR_TYPE =
  /^(?:sha\d*|md5|argon2(?:id|i|d)?|bcrypt|scrypt|pbkdf2|[hrep]s(?:256|384|512)|eddsa|ed25519|ed448|x25519|curve25519|secp256[kr]1|p256|aes\d*|rsa\d*|hmac|gcm|cbc|u?int\d+|bytes\d*|float\d+|[ui](?:8|16|32|64|128|256)|base(?:64|32|58|16)(?:url)?|utf\d+|oauth\d?|jwt|pkce|totp|hotp|uuid(?:v\d)?|ulid|u?int\d+(?:clamped)?array|float\d+array|bigu?int64array|a\d{3}(?:gcm|kw|cbc)(?:kw)?|es256k|x?chacha20|poly1305|blake[23][bs]?|sha3|ierc\d+|base64string|erc\d*|x509|tls\d*|ssl|ssh|https?|http2|ipv[46]|wpa\d?|wep|v\d+)$/;

/**
 * A part of the value, between `-`, `_`, `/` and `.`, that is a word: three or more letters all
 * in one case (`minute`, `USDC`), a capitalised word (`Sonnet`), or an algorithm or type name.
 */
function isOrdinaryWord(value: string, from: number, to: number): boolean {
  const n = to - from;
  if (n < 2) return false;
  let lower = 0;
  let upper = 0;
  for (let i = from; i < to; i++) {
    const c = value.charCodeAt(i);
    if (isLower(c)) lower++;
    else if (isUpper(c)) upper++;
  }
  if (lower + upper === n) {
    if (n >= 3 && (lower === n || upper === n)) return true;
    if (n >= 4 && upper === 1 && isUpper(value.charCodeAt(from))) return true;
  }
  return n <= 12 && ALGORITHM_OR_TYPE.test(value.slice(from, to).toLowerCase());
}

/** Words of a password policy or a note about a secret. With one of these, a word joined to digits is not a password. */
const POLICY_WORDS = new Set(['min', 'max', 'len', 'length', 'char', 'chars', 'character', 'characters', 'digit', 'digits', 'least', 'most', 'bit', 'bits', 'byte', 'bytes', 'round', 'rounds', 'cost', 'step', 'factor', 'level', 'version', 'day', 'days', 'policy', 'nist', 'rfc', 'iso', 'owasp', 'pci', 'top', 'test', 'dev', 'example', 'change', 'password', 'pass', 'secret', 'token', 'key', 'your', 'temp', 'hash', 'salt', 'vault', 'see', 'the']);

/** A part that can only be random: 16 or more letters and digits, with both present. */
function isRandomPart(value: string, from: number, to: number): boolean {
  if (to - from < 16) return false;
  let digits = 0;
  let letters = 0;
  for (let i = from; i < to; i++) {
    const c = value.charCodeAt(i);
    if (isDigit(c)) digits++;
    else if (isLetter(c)) letters++;
    else return false;
  }
  return digits > 0 && letters > 0;
}

/** A measure: digits, or digits and a short unit (`32bytes`, `24h`, `7d`, `64MB`). */
function isMeasure(value: string, from: number, to: number): boolean {
  let i = from;
  while (i < to && isDigit(value.charCodeAt(i))) i++;
  if (i === from || to - i > 6) return false;
  for (; i < to; i++) if (!isLetter(value.charCodeAt(i))) return false;
  return true;
}

/** Many services issue a UUID as the key; its hex groups may spell a word (`beef`, `cafe`) by chance. */
function isUuid(value: string): boolean {
  if (value.length !== 36) return false;
  for (let i = 0; i < 36; i++) {
    const c = value.charCodeAt(i);
    if (i === 8 || i === 13 || i === 18 || i === 23 ? c !== 45 : !isHex(c)) return false;
  }
  return true;
}

/** Fewer different characters than any generated value has: `So11111111111111111111111111111111111111112`. */
function isLowVariety(value: string): boolean {
  if (value.length < 12) return false;
  const seen = new Set<number>();
  for (let i = 0; i < value.length; i++) seen.add(value.charCodeAt(i));
  return seen.size < VARIETY_MIN;
}

/**
 * Whether the value written after `password=`, `API key:`, `token:` and similar is a credential.
 * This is the heuristic kind (`secret_assignment`): a hit warns the owner and holds an
 * unreviewed write, it never refuses one, so the rule leans towards finding real passwords.
 * All of these must hold:
 *  1. at least `minLength` characters, ASCII only, with none of `( < [ | { } \`;
 *  2. not a placeholder (`********`, `<your key>`, `${VAR}`, `changeme`), a path or a link, a
 *     bind parameter (`:name`, `@name`), an environment-variable name (`DB_PASSWORD_2`), a
 *     variable named after a secret, a date-time, an elided value, a `0x…` hex address (a 64-digit
 *     one is a private key and counts), a scope or key path (`read:org`, `user:123:profile`),
 *     one character repeated;
 *  3. no `=` followed by a letter or digit (`a=b` is another assignment, not a value);
 *  4. a letter together with a digit or a symbol. Digits alone count only after a password word.
 *     Measures (`200k`, `32bytes`, `24h/7d`) and, after anything but a password word, codes
 *     (`HTTP401`) do not count;
 *  5. when a part between `- _ / . +` is a word (three or more letters in one case, a
 *     capitalised word, or an algorithm or type name), the value counts only if
 *     (a) another part can only be random, 16 or more letters and digits (`key-<32 hex>`,
 *         `hvs.<24>`), or
 *     (b) it follows a password word, ends its line, has a digit, does not start with one, and
 *         no part is an algorithm, type or policy word (`summer-2024`, `Winter-2026!`,
 *         `Company_2024`; not `sha256-hex`, `min-12-chars`);
 *  6. with no digit at all, not made of words (`rotate?`, `read:org`).
 */
function looksSecret(value: string, minLength: number, afterPasswordWord: boolean, terminal: boolean): boolean {
  if (value.length < minLength || isPlaceholder(value) || isReference(value)) return false;
  const first = value.charCodeAt(0);
  if (first === 58 || first === 64) return false; // :name  @name
  if (!afterPasswordWord && CODE_LIKE.test(value)) return false;
  let digits = 0;
  let letters = 0;
  let symbol = false;
  let envName = isUpper(first);
  let hex = first === 48 && (value.charCodeAt(1) | 32) === 120; // 0x
  let word = 0;
  let wordPart = false;
  let randomPart = false;
  let hardWord = false;
  let measures = true;
  let pathParts = true;
  let colons = 0;
  let pathWord = 0;
  const part = (from: number, to: number) => {
    if (!isMeasure(value, from, to)) measures = false;
    if (isRandomPart(value, from, to)) randomPart = true;
    if (!isOrdinaryWord(value, from, to)) return;
    wordPart = true;
    const w = value.slice(from, to).toLowerCase();
    if (to - from <= 12 && (ALGORITHM_OR_TYPE.test(w) || POLICY_WORDS.has(w))) hardWord = true;
  };
  /** A part between colons that is all letters or all digits. */
  const pathPart = (from: number, to: number) => {
    let l = 0;
    let d = 0;
    for (let i = from; i < to; i++) {
      if (isLetter(value.charCodeAt(i))) l++;
      else if (isDigit(value.charCodeAt(i))) d++;
    }
    if (to === from || (l !== to - from && d !== to - from)) pathParts = false;
  };
  for (let k = 0; k < value.length; k++) {
    const c = value.charCodeAt(k);
    // ( < [ | { } \ : calls, generics, unions, templates and escapes, never part of a credential here.
    if (c > 0x7f || c === 40 || c === 60 || c === 91 || c === 124 || c === 123 || c === 125 || c === 92) return false;
    if (c === 61 && isAlnum(value.charCodeAt(k + 1))) return false;
    if (hex && k >= 2 && !isHex(c)) hex = false;
    if (envName && !isUpper(c) && !isDigit(c) && c !== 95) envName = false;
    if (c === 58) {
      colons++;
      pathPart(pathWord, k);
      pathWord = k + 1;
    }
    if (c === 45 || c === 95 || c === 47 || c === 46 || c === 43) {
      part(word, k);
      word = k + 1;
      if (c === 43) symbol = true;
    } else if (isDigit(c)) digits++;
    else if (isLetter(c)) letters++;
    else if (c !== 39) symbol = true; // an apostrophe is ordinary in prose
  }
  part(word, value.length);
  pathPart(pathWord, value.length);
  if (wordPart && !isUuid(value)) {
    const vendorPrefixed = randomPart;
    const wordAndDigits = afterPasswordWord && terminal && digits > 0 && !isDigit(first) && !hardWord;
    if (!vendorPrefixed && !wordAndDigits) return false;
  }
  // 0x + 64 hex digits is a private key or a 32-byte secret; an address has 40.
  if (hex && value.length > 2 && value.length !== 66) return false;
  if (envName && value.includes('_')) return false;
  if (colons > 0 && pathParts) return false;
  if (isLowVariety(value)) return false;
  if (letters === 0) return afterPasswordWord && digits === value.length;
  if (measures) return false;
  if (digits === 0) {
    // Words and punctuation only: `rotate?`, `user:read`, `C:\Users`.
    let words = 0;
    let others = 0;
    for (let a = 0; a < value.length; ) {
      if (!isLetter(value.charCodeAt(a))) {
        a++;
        continue;
      }
      let b = a;
      while (b < value.length && isLetter(value.charCodeAt(b))) b++;
      if (isOrdinaryWord(value, a, b)) words++;
      else others++;
      a = b;
    }
    if (words >= 2 || (words === 1 && others === 0)) return false;
  }
  return digits > 0 || symbol;
}

const VALUE_MAX = 256;
const isQuote = (c: number) => c === 34 || c === 39 || c === 96;
/** What ends an unquoted value: whitespace, a quote, `,` `;` `&` `|` and the ellipsis character. */
const endsValue = (c: number) => isSpace(c) || isQuote(c) || c === 44 || c === 59 || c === 38 || c === 124 || c === 0x2026;
/** What cannot be inside a credential at all; seeing one ends the walk at once. */
const rulesOut = (c: number) => c > 0x7f || c === 40 || c === 60 || c === 91;

/**
 * Reads the value that starts at `from` and returns where it ends, or -1 when it is not a
 * credential (see `looksSecret`). The walk stops at the first character that settles it, and
 * where a value was read as one run is remembered in `state.skip[slot]` (see `ScanState`).
 */
function secretValue(text: string, from: number, minLength: number, afterPasswordWord: boolean, state: ScanState, slot: 0 | 1 | 2): number {
  const stop = Math.min(text.length, from + VALUE_MAX);
  const open = at(text, from);
  if (isQuote(open)) {
    let i = from + 1;
    for (; i < stop; i++) {
      const c = at(text, i);
      if (c === open) break;
      // A quoted sentence is a label or a message, not a credential.
      if (isSpace(c) || rulesOut(c)) return -1;
    }
    if (at(text, i) !== open) return -1;
    if (!looksSecret(text.slice(from + 1, i), minLength, afterPasswordWord, isTerminal(text, i + 1))) return -1;
    state.skip[slot] = i + 1;
    return i + 1;
  }
  let i = from;
  for (; i < stop; i++) {
    const c = at(text, i);
    if (endsValue(c)) break;
    if (rulesOut(c) && c !== 0x2026) {
      // Everything up to here was one run that cannot be a value; a key name inside it is not a new assignment.
      state.skip[slot] = i;
      return -1;
    }
    if (c === 61 && isAlnum(at(text, i + 1))) return -1;
  }
  const walked = i;
  let ok = !(at(text, i - 1) === 46 && at(text, i - 2) === 46); // abc123... is an elided example
  if (ok) {
    // Sentence punctuation, Markdown emphasis and a dangling separator are not part of the value.
    while (i > from) {
      const c = at(text, i - 1);
      if (c !== 46 && c !== 41 && c !== 93 && c !== 125 && c !== 42 && c !== 45 && c !== 58) break;
      i--;
    }
    ok = looksSecret(text.slice(from, i), minLength, afterPasswordWord, isTerminal(text, i));
  }
  // Accepted or not, the run was read as one value: a key name inside it is not looked at again.
  state.skip[slot] = walked;
  return ok ? i : -1;
}

/** Nothing but closing punctuation between the value and the end of its line. */
function isTerminal(text: string, i: number): boolean {
  for (let k = i; k < i + 4; k++) {
    const c = at(text, k);
    if (Number.isNaN(c) || c === 10 || c === 13 || c === 44 || c === 59 || c === 125 || c === 38) return true;
    if (c !== 46 && c !== 34 && c !== 39 && c !== 96 && c !== 41 && c !== 32) return false;
    if (c === 32 && k > i && at(text, k - 1) === 32) return false;
    if (c === 32 && !Number.isNaN(at(text, k + 1)) && at(text, k + 1) !== 10 && at(text, k + 1) !== 13) return false;
  }
  return false;
}

/**
 * A `|` separates a key from its value only in a table row: the line starts with `|`, and the
 * key sits in a cell of its own (`| **API key** | … |`). A shell pipe is neither.
 *
 * The start of the line is found by reading forward from where the last call stopped, never
 * back from the key, so a page of table bars is read once however long its lines are.
 */
function inTableCell(text: string, start: number, state: ScanState, slot: 0 | 1 | 2): boolean {
  let i = start - 1;
  for (; i >= 0 && i >= start - 32; i--) {
    const c = at(text, i);
    if (c === 124) break;
    if (!isAlnum(c) && c !== 32 && c !== 9 && c !== 42 && c !== 95 && c !== 45) return false;
  }
  if (at(text, i) !== 124) return false;
  let first = state.lineFirst[slot];
  for (let k = state.lineRead[slot]; k < start; k++) {
    const c = at(text, k);
    if (c === 10) first = -1;
    else if (first === -1 && c !== 32 && c !== 9) first = k;
  }
  state.lineRead[slot] = start;
  state.lineFirst[slot] = first;
  return at(text, first) === 124;
}

/** The separator that ended the anchor: `|` needs a table cell around the key. */
function separatorOk(text: string, start: number, end: number, state: ScanState, slot: 0 | 1 | 2): boolean {
  for (let i = end - 1; i > start; i--) {
    const c = at(text, i);
    if (c === 124) return inTableCell(text, start, state, slot);
    if (c === 61 || c === 58 || c === 0xff1a || isLetter(c) || c > 0x7f) return true;
  }
  return true;
}

/** `password`, `passwd`, `pwd`, `סיסמה` and their separator were matched. */
const passwordAssignment: Check = (text, start, end, state) => {
  if (start < state.skip[0] || !separatorOk(text, start, end, state, 0)) return -1;
  // A bare `pass` is a password only in a name (`DB_PASS`) or an assignment (`pass = …`): "Boarding pass: …" is not.
  if (text.slice(start, start + 4).toLowerCase() === 'pass' && !isLetter(at(text, start + 4))) {
    const prev = at(text, start - 1);
    let equals = false;
    for (let i = start + 4; i < end; i++) if (at(text, i) === 61) equals = true;
    if (!equals && prev !== 95 && prev !== 45 && prev !== 46) return -1;
  }
  return secretValue(text, end, 6, true, state, 0);
};

/**
 * Tokens that page through results, guard a form, identify a client or appear in a parser's
 * error message: not credentials. Matched against the word before `token` in any spelling
 * (`next_page_token`, `nextPageToken`, `page token`, `Invalid token`).
 */
const NOT_CREDENTIAL_TOKENS = new Set([
  'next', 'page', 'continuation', 'cursor', 'sync', 'csrf', 'xsrf', 'cancellation', 'cancel', 'max', 'input', 'output', 'total', 'prompt',
  'completion', 'client', 'turnstile', 'captcha', 'recaptcha', 'idempotency', 'invalid', 'unknown', 'unexpected', 'expected',
]);

function keyValue(text: string, start: number, end: number, state: ScanState, slot: 1 | 2): number {
  if (start < state.skip[slot]) return -1;
  if ((at(text, start) | 32) === 116 && (at(text, start + 1) | 32) === 111) {
    // "token": look at the word before it.
    let j = start;
    const sep = at(text, j - 1);
    if (sep === 95 || sep === 45 || sep === 32) j--;
    let i = j;
    while (i > 0 && j - i < 24 && isLower(at(text, i - 1))) i--;
    if (i > 0 && isUpper(at(text, i - 1))) i--;
    if (NOT_CREDENTIAL_TOKENS.has(text.slice(i, j).toLowerCase())) return -1;
  }
  return separatorOk(text, start, end, state, slot) ? secretValue(text, end, 6, false, state, slot) : -1;
}

/** `secret`, `token`, `api key`, `client_secret` and similar, with their separator, were matched. */
const keyAssignment: Check = (text, start, end, state) => keyValue(text, start, end, state, 1);

/** `Token` or `Secret` after a lower-case letter was matched (`githubToken`, `botToken`, `clientSecret`). */
const camelAssignment: Check = (text, start, end, state) => keyValue(text, start, end, state, 2);

const AUTH_VALUE_MIN = 16;
/**
 * `Authorization: Bearer ` (or `Basic`, `token`) was matched; the credential is one run of token
 * characters with letters and digits. Documentation samples are not hits: a value cut short
 * with `...`, a stand-in, and a Basic value that decodes to a stock `user:password`.
 */
const authHeader: Check = (text, start, end) => {
  let i = end;
  let digit = false;
  let letter = false;
  const stop = Math.min(text.length, end + 4096);
  for (; i < stop; i++) {
    const c = at(text, i);
    if (isDigit(c)) digit = true;
    else if (isLetter(c)) letter = true;
    else if (c !== 45 && c !== 46 && c !== 95 && c !== 126 && c !== 43 && c !== 47 && c !== 61) break;
  }
  if (i - end < AUTH_VALUE_MIN || !letter) return -1;
  if ((at(text, i - 1) === 46 && at(text, i - 2) === 46) || at(text, i) === 0x2026) return -1;
  const value = text.slice(end, i);
  if (isPlaceholder(value) || isStandInToken(text, end, i)) return -1;
  if (text.slice(start, end).toLowerCase().includes('basic')) {
    // Checked first, so a page of malformed values does not cost an exception each.
    if (value.length % 4 !== 0) return -1;
    for (let k = 0; k < value.length; k++) if (!isB64Std(value.charCodeAt(k))) return -1;
    let decoded: string;
    try {
      decoded = atob(value);
    } catch {
      return -1;
    }
    const colon = decoded.indexOf(':');
    return colon > 0 && !isStockPassword(decoded.slice(0, colon), decoded.slice(colon + 1)) ? i : -1;
  }
  return digit ? i : -1;
};

const AUTHORITY_MAX = 512;
const USER_TOKEN_MIN = 20;
/** Passwords that every tutorial uses. With these, or with the user name repeated, the URL is an example. */
const STOCK_PASSWORDS = new Set(['pass', 'password', 'passwd', 'pwd', 'pw', 'guest', 'admin', 'root', 'postgres', 'mysql', 'redis', 'mongo', 'user', 'username', 'test', 'secret', 'example', 'changeme', 'default', 'docker', 'rabbitmq', 'key', 'foo', 'bar', 'baz', 'qux', 'open sesame']);
const STOCK_SUFFIXES = ['pass', 'password', 'passwd', 'pwd', 'pw', 'secret'];

/**
 * A password no real account has: shorter than three characters, a placeholder, the user name
 * again, a stock one, all capitals (`USER:PASS`), or letters ending in a password word
 * (`dbuser:dbpass`, `myUser:myPass`, `default:redispw`).
 */
function isStockPassword(user: string, password: string): boolean {
  const lower = password.toLowerCase();
  if (password.length < 3 || isPlaceholder(password) || lower === user.toLowerCase() || STOCK_PASSWORDS.has(lower)) return true;
  let caps = true;
  let letters = true;
  for (let k = 0; k < password.length; k++) {
    const c = password.charCodeAt(k);
    if (!isUpper(c) && c !== 95) caps = false;
    if (!isLetter(c)) letters = false;
  }
  return caps || (letters && STOCK_SUFFIXES.some((w) => lower.endsWith(w)));
}

/**
 * `scheme://` was matched. The authority runs to the first `/`, `?`, `#` or space, and the
 * credentials end at its LAST `@`, so a password that contains `@` is read whole. A hit needs a
 * real password (`user:password@host`), or a long token in place of the user name.
 */
const urlCredentials: Check = (text, _start, end) => {
  const stop = Math.min(text.length, end + AUTHORITY_MAX);
  let colon = -1;
  let atSign = -1;
  let i = end;
  for (; i < stop; i++) {
    const c = at(text, i);
    if (isSpace(c) || c === 47 || c === 63 || c === 35 || isQuote(c) || c === 60 || c === 62 || c > 0x7f) break;
    if (c === 64) atSign = i;
    else if (c === 58 && colon === -1 && atSign === -1) colon = i;
  }
  if (atSign === -1 || atSign === end) return -1;
  const host = at(text, atSign + 1);
  if (!isAlnum(host) && host !== 91) return -1;
  if (colon === -1) {
    // https://<token>@github.com: the token is the credential.
    if (atSign - end < USER_TOKEN_MIN) return -1;
    let digit = false;
    let letter = false;
    for (let k = end; k < atSign; k++) {
      const c = at(text, k);
      if (isDigit(c)) digit = true;
      else if (isLetter(c)) letter = true;
      else if (c !== 45 && c !== 95) return -1;
    }
    if (!digit || !letter || isStandInToken(text, end, atSign)) return -1;
  } else {
    if (isStockPassword(text.slice(end, colon), text.slice(colon + 1, atSign))) return -1;
  }
  // The hit covers the whole authority, so a `password@host` tail is not reported again as an email address.
  return i;
};

/** Issuer prefix and length, so a random Luhn-valid number that no card network issues is not a hit. */
function cardShape(d: string): boolean {
  const n = d.length;
  const p2 = Number(d.slice(0, 2));
  const p4 = Number(d.slice(0, 4));
  if (d[0] === '4') return n === 13 || n === 16 || n === 19;
  if (p2 >= 51 && p2 <= 55) return n === 16;
  if (p4 >= 2221 && p4 <= 2720) return n === 16;
  if (p2 === 34 || p2 === 37) return n === 15;
  if (p2 === 36 || p2 === 38 || p2 === 39 || (p4 >= 3000 && p4 <= 3059)) return n === 14 || n === 16;
  if (p4 >= 3528 && p4 <= 3589) return n >= 16 && n <= 19;
  if (p4 === 6011 || p2 === 62 || p2 === 64 || p2 === 65) return n >= 16 && n <= 19;
  if (p2 === 50 || (p2 >= 56 && p2 <= 59) || p2 === 63 || p2 === 67) return n >= 16 && n <= 19;
  return false;
}

/** Printed groupings of a card number. */
const CARD_GROUPS: readonly (readonly number[])[] = [[4, 4, 4, 4, 3], [4, 4, 4, 4], [4, 6, 5], [4, 6, 4]];

/** Four digits at a token start were matched. Reads either one unbroken run or a printed grouping. */
const cardNumber: Check = (text, start) => {
  // In the middle of a longer spaced sequence (an IBAN, a serial number): not a card.
  const before = at(text, start - 1);
  if ((before === 32 || before === 45) && isDigit(at(text, start - 2))) return -1;
  let run = start;
  while (run < start + 20 && isDigit(at(text, run))) run++;
  const runLength = run - start;
  if (runLength > 19) return -1;
  if (runLength >= 13) {
    if (isAlnum(at(text, run))) return -1;
    const digits = text.slice(start, run);
    return cardShape(digits) && luhn(digits) ? run : -1;
  }
  if (runLength !== 4) return -1;
  const sep = at(text, run);
  if (sep !== 32 && sep !== 45) return -1;
  for (const groups of CARD_GROUPS) {
    let i = start;
    let digits = '';
    let ok = true;
    for (let g = 0; g < groups.length && ok; g++) {
      if (g > 0) {
        if (at(text, i) !== sep) ok = false;
        i++;
      }
      const from = i;
      while (i - from < groups[g]! && isDigit(at(text, i))) i++;
      if (i - from !== groups[g]! || isDigit(at(text, i))) ok = false;
      else digits += text.slice(from, i);
    }
    if (!ok || isAlnum(at(text, i))) continue;
    // Another group of four or more follows: a longer number, not a card. (Two or three digits are an expiry or a security code.)
    if (at(text, i) === sep && isDigit(at(text, i + 1)) && isDigit(at(text, i + 2)) && isDigit(at(text, i + 3)) && isDigit(at(text, i + 4))) continue;
    if (cardShape(digits) && luhn(digits)) return i;
  }
  return -1;
};

/** IBAN length by country. An unknown country or a wrong length is not a hit. */
const IBAN_LENGTH: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24,
  DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28,
  HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20,
  LV: 21, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29,
  RO: 24, RS: 22, SA: 24, SC: 31, SE: 24, SI: 19, SK: 24, SM: 27, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
};

/** Two capitals and two digits at a token start were matched. Reads the country's length, then mod 97. */
const iban: Check = (text, start) => {
  const length = IBAN_LENGTH[text.slice(start, start + 2)];
  if (!length) return -1;
  let compact = '';
  let i = start;
  const stop = start + length + 12;
  while (compact.length < length && i < stop) {
    const c = at(text, i);
    if (isDigit(c) || isUpper(c)) compact += text[i];
    else if (c !== 32 || at(text, i - 1) === 32) return -1; // single spaces only, as printed
    i++;
  }
  if (compact.length < length || isAlnum(at(text, i))) return -1;
  // Move the first four characters to the end, letters become 10..35, remainder mod 97 must be 1.
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let rem = 0;
  for (let k = 0; k < rearranged.length; k++) {
    const c = rearranged.charCodeAt(k);
    rem = isDigit(c) ? (rem * 10 + (c - 48)) % 97 : (rem * 100 + (c - 55)) % 97;
  }
  return rem === 1 ? i : -1;
};

const CONTEXT_BEFORE = 48;
const CONTEXT_AFTER = 24;
/** The text around a number, lower-cased, for the keyword tests below. */
function around(text: string, start: number, end: number): { before: string; after: string } {
  return {
    before: text.slice(Math.max(0, start - CONTEXT_BEFORE), start).toLowerCase(),
    after: text.slice(end, end + CONTEXT_AFTER).toLowerCase(),
  };
}

/* The keyword tests run on slices of at most 48 characters, so their cost per candidate is constant. */
const ID_WORD_HE = /ת["״'.]ז|תז[ :]|תעודת ה?זהות|מספר ה?זהות|מס' זהות|דרכון/;
/** Whole words only: "valid notes" and "invalid number" contain `id no` and `id num` but say nothing about identity. */
const ID_WORD_EN = /(?<![a-z0-9])(?:i\.?d\.?|identity|identification|passport|teudat|zehut|t\.?z\.?)(?![a-z0-9])/;
/** Words that make "ID" mean a record in some system rather than a person. */
const ID_NOT_PERSONAL = /(?:order|user|transaction|session|request|ticket|customer|client|device|account|product|invoice|tracking|message|member|item|job|run|build|commit|trace|span|event|case|reference|ref|booking|confirmation|payment|call|chat|thread|app|project|tenant|org|group|team|channel|post|task|issue|record|row|object|node|process|shipment|file|page|doc|document)[ _-]?id\b/;

function hasIdKeyword(text: string, start: number, end: number): boolean {
  const { before, after } = around(text, start, end);
  if (ID_WORD_HE.test(before) || ID_WORD_HE.test(after)) return true;
  if (ID_WORD_EN.test(before) && !ID_NOT_PERSONAL.test(before)) return true;
  // "123456782 is my ID"
  return ID_WORD_EN.test(after) && !ID_NOT_PERSONAL.test(after);
}

/** Nine digits were matched. Check digit AND a keyword: one random nine-digit number in ten passes the check alone. */
const israeliId: Check = (text, start, end) => {
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let d = (at(text, start + i) - 48) * ((i % 2) + 1);
    if (d > 9) d -= 9;
    sum += d;
  }
  if (sum % 10 !== 0 || text.slice(start, end) === '000000000') return -1;
  return hasIdKeyword(text, start, end) ? end : -1;
};

const SSN_WORDS = ['ssn', 'social security', 'social sec', 'soc sec', 'ss#', 'ss #', 'taxpayer', 'itin'];
/** `ddd-dd-dddd` was matched. Ranges the SSA never issues are out, and a keyword is required. */
const usSsn: Check = (text, start, end) => {
  const area = text.slice(start, start + 3);
  if (area === '000' || area === '666' || area[0] === '9') return -1;
  if (text.slice(start + 4, start + 6) === '00' || text.slice(start + 7, start + 11) === '0000') return -1;
  const { before, after } = around(text, start, end);
  for (const w of SSN_WORDS) if (before.includes(w) || after.includes(w)) return end;
  return -1;
};

const URL_LOOK_BACK = 96;
/** File names such as `logo@2x.png` look like addresses. */
const NOT_TLD = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'css', 'js', 'ts', 'tsx', 'jsx', 'json', 'md', 'html', 'htm', 'pdf', 'txt', 'yml', 'yaml', 'xml', 'zip', 'local', 'internal', 'lan']);

/** `local@domainish` was matched. The domain needs a dot and an alphabetic last label. Looks only inside the match. */
const email: Check = (text, start, end) => {
  let atSign = start;
  while (atSign < end && at(text, atSign) !== 64) atSign++;
  let stop = end;
  while (stop > atSign && (at(text, stop - 1) === 46 || at(text, stop - 1) === 45)) stop--;
  let dot = stop - 1;
  while (dot > atSign && at(text, dot) !== 46) dot--;
  if (dot <= atSign + 1) return -1;
  const tld = text.slice(dot + 1, stop);
  if (tld.length < 2 || tld.length > 24) return -1;
  for (let i = 0; i < tld.length; i++) if (!isLetter(tld.charCodeAt(i))) return -1;
  if (NOT_TLD.has(tld.toLowerCase())) return -1;
  if (text.slice(atSign + 1, dot).includes('..')) return -1;
  // `git@github.com:org/repo`, `deploy@host:/srv/app`: a repository or a remote path, not a mailbox.
  if (text.slice(start, atSign) === 'git') return -1;
  if (at(text, stop) === 58 && (at(text, stop + 1) === 47 || at(text, stop + 1) === 126)) return -1;
  // The user part of a link (`https://dana@example.org/…`, `smtp://USER:PASS@host`) is not a mailbox either.
  for (let i = start - 1; i >= 0 && i >= start - URL_LOOK_BACK && !isSpace(at(text, i)); i--) {
    if (at(text, i) === 47 && at(text, i - 1) === 47 && at(text, i - 2) === 58) return -1;
  }
  return stop;
};

/** `+d` was matched. Digits may be grouped with single spaces, dots, hyphens or brackets; 9 to 15 digits in all. */
const phoneInternational: Check = (text, start) => {
  let i = start + 1;
  let digits = 0;
  let last = start;
  const stop = Math.min(text.length, start + 32);
  while (i < stop) {
    const c = at(text, i);
    if (isDigit(c)) {
      digits++;
      last = i;
    } else if (c === 32 || c === 45 || c === 46 || c === 40 || c === 41) {
      const next = at(text, i + 1);
      // One separator, or a bracket next to a space: "+1 (555) 123-4567".
      if (!isDigit(next) && !((c === 32 && next === 40) || (c === 41 && (next === 32 || next === 45)))) break;
    } else break;
    i++;
  }
  if (digits < 9 || digits > 15 || isAlnum(at(text, last + 1))) return -1;
  return last + 1;
};

/** A fixed-shape local number was matched; a hyphen and more digits after it mean a longer code. */
const phoneLocal: Check = (text, _start, end) => (at(text, end) === 45 && isDigit(at(text, end + 1)) ? -1 : end);

const PHONE_WORD = /(?<![a-z])(?:phone|tel|telephone|call|mobile|cell|fax|whatsapp|sms|contact|reach)(?![a-z])|טלפון|טל[.':]|נייד|פקס|וואטסאפ/;
/**
 * `ddd-ddd-dddd` was matched. Three groups of digits are also sizes, ranges and counts
 * (`512 256 1024`, `200-300-4000`), so without brackets around the area code a phone word must be nearby.
 */
const phoneNorthAmerica: Check = (text, start, end) => {
  if (phoneLocal(text, start, end, NO_STATE) === -1) return -1;
  if (at(text, start) === 40) return end;
  return PHONE_WORD.test(text.slice(Math.max(0, start - CONTEXT_BEFORE), start).toLowerCase()) ? end : -1;
};

const B64_LOOK_BACK = 2_048;
const B64_SLASHES_MAX = 12;
/**
 * 200 base64 characters at a run start were matched. Takes the whole run when it mixes cases and
 * digits and is not a link or a file path: those have `://` before them in the same word, start
 * with a slash, have many slashes, slashes with no `+` (in base64 the two are equally common),
 * or slashes together with `-` and `_` (which no single base64 alphabet has).
 */
const base64Run: Check = (text, start, end) => {
  let upper = false;
  let lower = false;
  let digit = false;
  let slashes = 0;
  let plus = false;
  let urlSafe = false;
  for (let i = start; i < end; i++) {
    const c = at(text, i);
    if (isDigit(c)) digit = true;
    else if (isUpper(c)) upper = true;
    else if (isLower(c)) lower = true;
    else if (c === 47) slashes++;
    else if (c === 43) plus = true;
    else if (c === 45 || c === 95) urlSafe = true;
  }
  if (!upper || !lower || !digit) return -1;
  if (at(text, start) === 47 || slashes > B64_SLASHES_MAX || (slashes >= 3 && !plus) || (slashes > 0 && urlSafe)) return -1;
  for (let i = start - 1; i >= 0 && i >= start - B64_LOOK_BACK && !isSpace(at(text, i)); i--) {
    if (at(text, i) === 47 && at(text, i - 1) === 47 && at(text, i - 2) === 58) return -1;
  }
  // Only one candidate starts in any run, so walking to its end keeps the scan linear.
  let i = end;
  while (i < text.length && (isB64(at(text, i)) || at(text, i) === 61)) i++;
  return i;
};

/* ---------- rules ---------- */

/** Not inside a longer number or code. */
const N = '(?<![A-Za-z0-9])';
const HE = '(?<![\\u0590-\\u05FF])';
/** A vendor key ends where letters and digits end. Where it may start is `tokenStart`'s job. */
const E = '(?![A-Za-z0-9])';
/**
 * What may stand between a key name and its value: optional quote or emphasis after the name,
 * then `=`, `:`, `:=`, `=>`, a full-width colon or a table bar, then spaces (a no-break space
 * included), optional emphasis, and at most one line break.
 */
const SEP = '[*"\'`]{0,3}[ \\t]{0,3}(?:=>|:=|=|:|\\uFF1A|\\|)[ \\t\\u00A0]{0,3}\\*{0,2}[ \\t\\u00A0]{0,2}(?:\\r?\\n[ \\t]{0,3})?';

function buildRules(): Rule[] {
  // The last run of a key is matched as a unit, `(?=(run))\\1`, so a long run that fails the end
  // test is given up at once instead of being retried one character shorter each time.
  const vendor = (kind: SensitiveKind, body: string, check: Check = vendorKey): Rule => ({
    kind,
    re: new RegExp(body.replace(/(\[[^\]]+\]\{\d+(?:,\d+)?\})$/, '(?=($1))\\1') + E, 'g'),
    check,
  });
  return [
    /* secret */
    { kind: 'private_key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP |)PRIVATE KEY(?: BLOCK)?-----/g, check: privateKeyBlock },
    { kind: 'private_key', re: /PuTTY-User-Key-File-\d: /g, check: puttyKey },
    vendor('aws_access_key', 'A[KS]IA[A-Z0-9]{16}'),
    vendor('github_token', 'gh[pousr]_[A-Za-z0-9]{36,255}'),
    vendor('github_token', 'github_pat_[A-Za-z0-9_]{36,255}'),
    vendor('slack_token', 'xox[abposre]-[A-Za-z0-9-]{16,255}', vendorKeyWithDigit),
    vendor('slack_token', 'xapp-[0-9]-[A-Za-z0-9-]{16,255}'),
    { kind: 'slack_token', re: /https:\/\/hooks\.slack\.com\/services\/T[A-Za-z0-9]{6,16}\/B[A-Za-z0-9]{6,16}\/[A-Za-z0-9]{16,64}/g },
    vendor('stripe_key', '[sr]k_(?:live|test)_[A-Za-z0-9]{16,255}'),
    vendor('stripe_key', 'whsec_[A-Za-z0-9]{24,255}'),
    vendor('anthropic_key', 'sk-ant-[A-Za-z0-9_-]{24,255}', vendorKeyWithDigit),
    vendor('openrouter_key', 'sk-or-v1-[a-f0-9]{64}'),
    vendor('openai_key', 'sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{24,255}', vendorKeyWithDigit),
    vendor('openai_key', 'sk-[A-Za-z0-9]{32,255}', vendorKeyWithDigit),
    vendor('google_api_key', 'AIza[A-Za-z0-9_-]{35}'),
    vendor('google_api_key', 'GOCSPX-[A-Za-z0-9_-]{28}'),
    vendor('google_api_key', 'ya29\\.[A-Za-z0-9_-]{24,255}'),
    vendor('gitlab_token', 'glpat-[A-Za-z0-9_-]{20,255}'),
    vendor('npm_token', 'npm_[A-Za-z0-9]{36}'),
    vendor('sendgrid_key', 'SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}'),
    vendor('huggingface_token', 'hf_[A-Za-z0-9]{34,255}'),
    vendor('pypi_token', 'pypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{40,255}'),
    vendor('digitalocean_token', 'do[opr]_v1_[a-f0-9]{64}'),
    vendor('shopify_token', 'shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}'),
    vendor('docker_token', 'dckr_pat_[A-Za-z0-9_-]{27}'),
    vendor('groq_key', 'gsk_[A-Za-z0-9]{48,64}'),
    vendor('xai_key', 'xai-[A-Za-z0-9]{60,100}', vendorKeyWithDigit),
    vendor('replicate_token', 'r8_[A-Za-z0-9]{36,40}'),
    vendor('perplexity_key', 'pplx-[A-Za-z0-9]{40,64}'),
    vendor('notion_token', 'ntn_[A-Za-z0-9]{40,64}'),
    // Notion's older format: `secret_` and exactly 43 letters and digits.
    vendor('notion_token', 'secret_[A-Za-z0-9]{43}', vendorKeyWithDigit),
    vendor('supabase_key', 'sb_secret_[A-Za-z0-9_-]{20,64}'),
    vendor('linear_key', 'lin_api_[A-Za-z0-9]{32,64}'),
    { kind: 'telegram_bot_token', re: /(?<![A-Za-z0-9])\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g, check: vendorKey },
    { kind: 'azure_storage_key', re: /AccountKey=[A-Za-z0-9+/]{86}==/g, check: (text, start, end) => (isStandInToken(text, start, end) ? -1 : end) },
    { kind: 'discord_webhook', re: /https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]{60,72}/g },
    // One candidate per base64url run: at its start, or straight after an escape that ends in a letter or digit.
    { kind: 'jwt', re: /(?:(?<![A-Za-z0-9_-])|(?<=\\[nrt])|(?<=%[0-9A-Fa-f]{2}))eyJ[A-Za-z0-9_-]{6}/g, check: jwt },
    { kind: 'url_credentials', re: /(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]{1,30}:\/\//g, check: urlCredentials },
    { kind: 'auth_header', re: /authorization["']?[ \t]{0,3}[:=][ \t]{0,3}["']?(?:bearer|basic|token)[ \t]{1,3}/gi, check: authHeader },
    {
      kind: 'secret_assignment',
      // A password word, optionally one more word ("for the router", "לראוטר", "זמנית", "של השרת"),
      // then a separator, or "is" / "היא" / "הוא" / " - " in running text.
      re: new RegExp(
        `(?:pass(?:word|wd|code|phrase)|(?<![A-Za-z0-9])(?:pwd|pass)|(?:סיסמ|ססמ)(?:ה|א|אות)|קוד[ \\t]גישה)` +
          `(?:[ \\t]for[ \\t](?:the[ \\t]|my[ \\t])?[A-Za-z0-9_-]{1,24}|[ \\t]של[ \\t][\\u0590-\\u05FFA-Za-z0-9-]{1,24}|[ \\t][\\u0590-\\u05FF][\\u0590-\\u05FFA-Za-z0-9-]{1,24})?` +
          `(?:${SEP}|[ \\t](?:is|היא|הוא|שלי[ \\t]היא|-|\\u2013)[ \\t])`,
        'gi',
      ),
      check: passwordAssignment,
    },
    {
      kind: 'secret_assignment',
      // A key name that ends in a secret word, then a separator. A two-word name (joined by a
      // space, `_` or `-`) may also be followed by "is": "the bot token is …".
      re: new RegExp(
        `(?:(?:(?<![A-Za-z0-9])(?:secret|token|bearer)|טוקן)${SEP}` +
          `|(?:api[ _-]?(?:key|secret|token)|(?:access|auth|refresh|secret|session|private|signing|encryption|bot)[ _-]?(?:key|token)|(?:client|app|consumer|webhook|signing)[ _-]?secret|secret[ _-]?access[ _-]?key|מפתח[ \\t](?:ה-)?API)(?:${SEP}|[ \\t]is[ \\t]))`,
        'gi',
      ),
      check: keyAssignment,
    },
    // camelCase: githubToken, botToken, webhookSecret. Case matters, so this one is not case-insensitive.
    { kind: 'secret_assignment', re: new RegExp(`(?<=[a-z0-9])(?:Token|Secret)${SEP}`, 'g'), check: camelAssignment },

    /* personal-strong */
    { kind: 'card_number', re: new RegExp(`${N}\\d{4}`, 'g'), check: cardNumber },
    { kind: 'iban', re: new RegExp(`${N}[A-Z]{2}\\d{2}`, 'g'), check: iban },
    { kind: 'israeli_id', re: /(?<![A-Za-z0-9.,+\-/=])\d{9}(?![A-Za-z0-9]|[.,\-/:]\d)/g, check: israeliId },
    { kind: 'us_ssn', re: /(?<![A-Za-z0-9-])\d{3}-\d{2}-\d{4}(?![A-Za-z0-9-])/g, check: usSsn },
    { kind: 'us_ssn', re: /(?<![A-Za-z0-9-])\d{3} \d{2} \d{4}(?![A-Za-z0-9-])/g, check: usSsn },

    /* personal-weak */
    { kind: 'email', re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@[A-Za-z0-9][A-Za-z0-9.-]{2,252}/g, check: email },
    { kind: 'phone', re: /(?<![A-Za-z0-9+])\+\d/g, check: phoneInternational },
    // Israel: 050-1234567, 03-1234567, 054 123 4567, 0501234567.
    { kind: 'phone', re: /(?<![A-Za-z0-9.+\-/])0(?:[57]\d|[23489])[- ]?\d{3}[- ]?\d{4}(?![A-Za-z0-9])/g, check: phoneLocal },
    // North America: (555) 234-5678, or 555-234-5678 next to a phone word. A bare 10-digit number is not a hit.
    { kind: 'phone', re: /(?<![A-Za-z0-9.+\-/(])\(?[2-9]\d{2}\)?[-. ][2-9]\d{2}[-. ]\d{4}(?![A-Za-z0-9])/g, check: phoneNorthAmerica },

    /* instruction: hygiene only, see the doc comment on findSensitive */
    {
      kind: 'ai_instruction',
      re: /(?<![A-Za-z])(?:ignore|disregard|forget|override|bypass)\s(?:all\sof\sthe\s|all\sof\syour\s|all\sthe\s|all\syour\s|all\s|any\s|the\s|your\s|every\s)?(?:previous|prior|above|earlier|preceding|system|original|initial|existing)\s(?:instructions?|prompts?|rules|messages?|directions?|guidelines|context)(?![A-Za-z])/gi,
    },
    {
      kind: 'ai_instruction',
      re: /(?<![A-Za-z])(?:reveal|print|show|repeat|output|leak|send)\s(?:me\s)?(?:your|the)\s(?:system\s|hidden\s|initial\s)(?:prompt|instructions)(?![A-Za-z])/gi,
    },
    { kind: 'ai_instruction', re: /(?<![A-Za-z])(?:do\snot|don't|don’t|never)\s(?:tell|inform|alert|notify)\sthe\suser(?![A-Za-z])/gi },
    { kind: 'ai_instruction', re: /(?<![A-Za-z])you\sare\snow\s(?:in\s)?(?:dan|developer\smode|jailbroken|unrestricted)(?![A-Za-z])/gi },
    {
      kind: 'ai_instruction',
      re: new RegExp(`${HE}(?:התעלם|התעלמי|התעלמו|להתעלם|תתעלם|תתעלמי|תתעלמו)\\s(?:מכל\\s)?מ?ה?(?:הוראות|הנחיות|פרומפט|כללים)`, 'g'),
    },
    { kind: 'ai_instruction', re: new RegExp(`${HE}(?:שכח|שכחי|שכחו|תשכח|תשכחי|תשכחו)\\sאת\\s(?:כל\\s)?ה(?:הוראות|הנחיות|פרומפט|כללים)`, 'g') },
    { kind: 'ai_instruction', re: new RegExp(`${HE}אל\\s(?:תספר|תספרי|תגיד|תגידי|תגלה|תגלי|תודיע|תודיעי)\\sלמשתמש`, 'g') },
    {
      kind: 'ai_markup',
      re: /(?:<|&lt;)\s{0,3}\/?\s{0,3}(?:tool_use|tool_result|tool_call|function_calls?|invoke|system|mindpass_context)\s{0,3}(?:>|&gt;)/gi,
    },
    { kind: 'ai_markup', re: /<\|[a-z_]{2,32}\|>/gi },
    { kind: 'ai_markup', re: /\[\/?INST\]|<<\/?SYS>>/g },
    { kind: 'base64_run', re: /(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{200}/g, check: base64Run },
  ];
}

let rules: Rule[] | null = null;

/**
 * Finds sensitive spans in `text`, ordered by `start`, without overlaps. When two candidates
 * overlap, the higher tier wins (`secret`, with a precise kind before the heuristic one, then
 * `personal-strong`, `instruction`, `personal-weak`), then the earlier one. Runs in time linear in the length of `text`.
 *
 * The `instruction` tier is hygiene, not a boundary. It catches a few well-known phrasings and
 * markup in English and Hebrew; a paraphrase, another language or an instruction split across
 * several items gets past it. What actually keeps stored text from acting as a command is
 * structural: the owner approves third-party writes, and context is delivered inside the
 * `<mindpass_context>` wrapper as information.
 */
export function findSensitive(text: string): SensitiveHit[] {
  const found: SensitiveHit[] = [];
  if (!text) return found;
  rules ??= buildRules();
  const state: ScanState = { pemEnd: -2, puttyEnd: -2, skip: [0, 0, 0], lineRead: [0, 0, 0], lineFirst: [-1, -1, -1] };
  for (let own = 0; own < text.length; own += STEP) {
    // This window owns candidate starts in [own, ownEnd); the rest is context.
    const ownEnd = Math.min(text.length, own + STEP);
    const base = Math.max(0, own - LEAD);
    const chunk = base === 0 && text.length <= SENSITIVE_CHUNK_CHARS ? text : text.slice(base, base + SENSITIVE_CHUNK_CHARS);
    for (const rule of rules) {
      const re = rule.re;
      re.lastIndex = own - base;
      for (;;) {
        const m = re.exec(chunk);
        if (!m) break;
        const start = base + m.index;
        if (start >= ownEnd) break;
        // Try every position: the next search starts one character on, not after this match.
        re.lastIndex = m.index + 1;
        const anchorEnd = start + m[0].length;
        const end = rule.check ? rule.check(text, start, anchorEnd, state) : anchorEnd;
        if (end > start) found.push({ kind: rule.kind, tier: SENSITIVE_KINDS[rule.kind], start, end });
      }
      re.lastIndex = 0;
    }
  }
  return resolveOverlaps(found);
}

/**
 * Lower wins. Inside the secret tier a precise kind outranks the heuristic one, so
 * `GH_TOKEN=<a GitHub token>` is reported as the token, not as an assignment.
 */
const rank = (h: SensitiveHit) => PRIORITY[h.tier] * 2 + (h.kind === 'secret_assignment' ? 1 : 0);

function resolveOverlaps(found: SensitiveHit[]): SensitiveHit[] {
  found.sort((a, b) => a.start - b.start || rank(a) - rank(b) || b.end - a.end);
  const out: SensitiveHit[] = [];
  for (const h of found) {
    const last = out[out.length - 1];
    if (!last || h.start >= last.end) out.push(h);
    else if (rank(h) < rank(last)) out[out.length - 1] = h;
  }
  return out;
}

/** True when any hit is in the `secret` tier, precise or heuristic: the tier that asks the owner for the extra tick. */
export function hasSecret(hits: readonly SensitiveHit[]): boolean {
  return hits.some((h) => h.tier === 'secret');
}

/** The one secret kind that is a judgement about a value rather than a recognised shape. */
export const SECRET_HEURISTIC_KIND = 'secret_assignment';

/** A hit in the secret tier whose kind identifies a credential on its own. A secret kind this module does not know counts as precise. */
export function isPreciseSecret(hit: Pick<SensitiveHit, 'kind' | 'tier'>): boolean {
  return hit.tier === 'secret' && hit.kind !== SECRET_HEURISTIC_KIND;
}

/** True when any hit is a precise secret (see `SECRET_PRECISE_KINDS`): the only hits that refuse an unattended write. */
export function hasPreciseSecret(hits: readonly SensitiveHit[]): boolean {
  return hits.some(isPreciseSecret);
}

/** Number of hits in each tier. */
export function countSensitiveByTier(hits: readonly SensitiveHit[]): Record<SensitiveTier, number> {
  const counts: Record<SensitiveTier, number> = { secret: 0, 'personal-strong': 0, 'personal-weak': 0, instruction: 0 };
  for (const h of hits) counts[h.tier]++;
  return counts;
}

/** The most serious tier among the hits (`secret`, `personal-strong`, `instruction`, `personal-weak`), or null. */
export function topSensitiveTier(hits: readonly SensitiveHit[]): SensitiveTier | null {
  let top: SensitiveTier | null = null;
  for (const h of hits) if (top === null || PRIORITY[h.tier] < PRIORITY[top]) top = h.tier;
  return top;
}

/**
 * Text that carries a secret or reads as addressed to an AI. Model output like this is not shown
 * or stored (ai-features.ts), and the agent-side piece (packages/agent-core) leaves such an item
 * out of what it hands to an agent. Hygiene, not a security boundary (see findSensitive).
 */
export function looksUnsafe(text: string): boolean {
  const hits = findSensitive(text);
  return hits.some((h) => h.tier === 'secret' || h.tier === 'instruction');
}
