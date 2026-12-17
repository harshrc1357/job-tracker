// Employer and role normalisation for the Linker. Pure, no I/O.

// Hiring platforms. Never an employer: they only carry the mail (GLOSSARY: Via).
const ATS_NAMES = new Set([
  "icims", "greenhouse", "lever", "workday", "myworkdayjobs", "ashby", "smartrecruiters",
  "taleo", "jobvite", "bamboohr", "successfactors", "oracle recruiting", "linkedin", "indeed",
  "hiring team", "talent acquisition", "recruiting", "careers",
  // Job boards and an apply-for-you service: they carry mail for other companies.
  "ziprecruiter", "pluto", "talentpluto",
  // Test platforms: they deliver the test, never employ (docs/assessment-link-patterns.md B8).
  // micro1, Turing and Terac also hire, so they are not here.
  "hackerrank", "hackerearth", "codesignal", "codility", "coderbyte", "coderpad", "testgorilla", "testdome",
  "devskiller", "imocha", "mettl", "mercer mettl", "vervoe", "karat", "criteria", "criteriacorp", "shl",
  "modern hire", "modernhire", "hirevue", "hireflix", "spark hire", "predictive index", "the predictive index",
  "pymetrics", "harver", "alva labs", "crosschq", "willo", "culture index",
]);

// Canonical names for employers that go by more than one. Extend as real mail shows more.
const EMPLOYER_ALIASES: Record<string, string> = {
  hpe: "hewlett packard enterprise",
  "hp enterprise": "hewlett packard enterprise",
  "hewlett packard enterprise": "hewlett packard enterprise",
  aws: "amazon web services",
  "amazon web services": "amazon web services",
  getorbit: "orbit",
  "cedar fellowship": "cedar",
};

// Aliases from the owner's own mail are private. They live in the database (employer_aliases),
// never in this public file, and whoever runs the Linker loads them first (loadEmployerAliases in
// store.ts). Until then only the list above applies. Keys and names are already normalised.
let ownerAliases: ReadonlyMap<string, string> = new Map();

export function setOwnerAliases(rows: readonly { alias: string; employer: string }[]): void {
  const map = new Map<string, string>();
  for (const row of rows) {
    const from = cleanEmployerName(row.alias);
    const to = cleanEmployerName(row.employer);
    if (!from || !to) continue;
    const key = dropTrailingKindWords(from);
    const name = EMPLOYER_ALIASES[to] ?? dropTrailingKindWords(to);
    if (key !== name) map.set(key, name);
  }
  ownerAliases = map;
}

const CORP_SUFFIX = /\b(inc|incorporated|llc|ltd|corp|corporation|co|company|plc|gmbh|limited)\b\.?/g;

// A web address on a name: "Ravenna.io, Inc." is Ravenna.
const DOMAIN_SUFFIX = /\.(com|io|ai|net|org|dev|app)\b/g;

// Words that say what kind of company it is, not which one: "Sorrel Technologies" is
// Sorrel. Kept short on purpose. A word that can tell two companies apart ("Health",
// "Computer", "Systems") must stay, or "Zephyr" and "Zephyr Health" would merge.
const KIND_OF_COMPANY = new Set([
  "group", "technologies", "technology", "solutions", "integration", "management", "consulting", "holdings", "careers",
]);

function dropTrailingKindWords(name: string): string {
  const words = name.split(" ");
  while (words.length > 1 && KIND_OF_COMPANY.has(words[words.length - 1])) words.pop();
  return words.join(" ");
}

// A form letter whose blank was never filled in: "[company name]", "<Position>", "{role}".
export function isTemplateText(raw: string | null): boolean {
  return raw !== null && /^\s*[[<{].*[\]>}]\s*$/.test(raw);
}

// What a model writes in "employer" when the mail names no company: a note saying so, a list
// of several, or a description. Taken from real rows. A hedge after a real name ("KVG? (...)")
// is not here: the name is still usable.
const NON_EMPLOYER_PHRASES = [
  /\bnot an employer\b/,
  /\b(company|client|employer|organization) not (named|stated|given)\b/,
  /\bnot a single employer\b/,
  /^the role\b/,
  /\(multiple\)/,
  /\boutreach for a role\b/,
  /\(job:/,
  /\bco-founded by\b/,
];

export function isNonEmployer(raw: string | null): boolean {
  if (raw === null) return false;
  const lower = raw.toLowerCase();
  return NON_EMPLOYER_PHRASES.some((phrase) => phrase.test(lower));
}

// What a model writes in "role" when the email names none: a sentence about the application,
// a note that no role was named, or the employer's own name. Taken from real rows.
const NON_ROLE_PHRASES = [
  /\b(unnamed|unspecified)\b/,
  /\bnot (stated|specified|named|mentioned)\b/,
  /\byou applied\b/,
  /\byour application\b/,
  /\bapplication (at|to|for)\b/,
  /\bthank you for\b/,
  // A sentence about a code, not a job title such as "Security Code Reviewer".
  /\b(your|the) security code\b|^security code( for\b|$)/,
  /\bincomplete application\b/,
  /\bapplication (status|received|confirmation|form)\b/,
  /\bquestionnaire\b/,
  /\bnot explicit\b/,
  /\b(open role|current opening|career position|open position) at\b/,
  /^opportunity (at|with)\b/,
  // A whole role that names a kind of call or a placeholder, never a job.
  /^(job title|opportunity|strategy session|profile evaluation)$/,
  // A line about the next step of a process, copied from the mail ("Larkspur Global - Application Next Steps").
  /\bnext (steps|round)\b/,
  /^(interview|assessment|screening) (invitation|invite|request)$/,
  /^schedule (an?|your)\b/,
  // The step on its own: "Technical Assessment".
  /^(an? |the )?(technical |coding |online |take-?home )?(assessment|interview|screening)$/,
  // A test run's id copied in as the role: "llm-base-refactoring-test-94dad356-20260913".
  /^[a-z0-9]+(-[a-z0-9]+){3,}$/,
  // One word and "Application": a portal or business unit, not a job ("Cloudvane Application").
  /^[a-z0-9&.]+ application$/,
];

export function isNonRole(role: string | null, employer: string | null): boolean {
  if (role === null) return false;
  if (isTemplateText(role)) return true;
  const named = normalizeEmployer(role);
  if (named !== null && named === normalizeEmployer(employer)) return true;
  // "Pinecrest Caring role", "Juniper Fellowship Application", "Brightfen Assessment": the employer's
  // name plus a word for the mail, not a job.
  const bare = normalizeEmployer(role.replace(/\s+(role|application|assessment)$/i, ""));
  if (bare !== null && bare !== named && bare === normalizeEmployer(employer)) return true;
  const lower = role.toLowerCase();
  return NON_ROLE_PHRASES.some((phrase) => phrase.test(lower));
}

export function usableRole(role: string | null, employer: string | null): string | null {
  return isNonRole(role, employer) ? null : role;
}

// The same email with template text and non-roles taken out of its employer and role.
export function withoutNonNames<T extends { employer: string | null; role: string | null }>(email: T): T {
  const employer = isTemplateText(email.employer) || isNonEmployer(email.employer) ? null : email.employer;
  const role = usableRole(email.role, email.employer);
  if (employer === email.employer && role === email.role) return email;
  return { ...email, employer, role };
}

export function normalizeEmployer(raw: string | null): string | null {
  const cleaned = cleanEmployerName(raw);
  if (!cleaned) return null;
  // The alias table is checked first: "Amazon Web Services" must not lose a word below.
  if (EMPLOYER_ALIASES[cleaned]) return EMPLOYER_ALIASES[cleaned];
  const name = dropTrailingKindWords(cleaned);
  return ownerAliases.get(name) ?? name;
}

// The name in lower case with punctuation, legal suffixes, "the" and a "via" platform taken off.
function cleanEmployerName(raw: string | null): string | null {
  if (!raw) return null;
  // "Hewlett Packard Enterprise (HPE)": the note in brackets is a second name or a parent.
  const withoutNote = raw.replace(/\([^)]*\)/g, " ");
  const source = /[a-z0-9]/i.test(withoutNote) ? withoutNote : raw;
  const cleaned = source
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .replace(DOMAIN_SUFFIX, " ")
    .replace(/[.,]/g, " ")
    .replace(/[^a-z0-9& ]+/g, " ")
    .replace(CORP_SUFFIX, " ")
    .replace(/^the\s+/, "")
    .replace(/\s+/g, " ")
    // "Acme via Greenhouse": what follows "via" is the platform that carried the mail.
    .replace(/\s+via\s+.*$/, "")
    .trim();
  return cleaned || null;
}

export function isAtsName(raw: string | null): boolean {
  const n = normalizeEmployer(raw);
  return n !== null && ATS_NAMES.has(n);
}

const MIN_NAME_LETTERS = 3;
const lettersIn = (s: string) => (s.match(/[a-z]/g) ?? []).length;

// "Dunmore / Everly" holds two names. A slash inside one name (K/RO, UN/VELT, Quill40/40) does
// not: it splits only when every part still has a real name of its own.
function alternatives(raw: string): string[] {
  // A slash inside a bracket note ("KVG? (brand/organization ...)") is not between two names.
  const parts = raw.replace(/\([^)]*\)/g, " ").split("/");
  if (parts.length < 2) return [raw];
  const names = parts.map(normalizeEmployer);
  return names.every((n) => n !== null && lettersIn(n) >= MIN_NAME_LETTERS) ? parts : [raw];
}

// Every name an employer string gives, with platform names left out. Empty when none is left.
export function employerKeys(raw: string | null): string[] {
  if (!raw) return [];
  const keys = alternatives(raw).map(normalizeEmployer).filter((k): k is string => k !== null && !ATS_NAMES.has(k));
  return [...new Set(keys)];
}

// Whether an employer string names a company at all. The Linker treats the same strings as an
// unresolved employer and sends the email to Review.
export function hasUsableEmployer(raw: string | null): boolean {
  return !isTemplateText(raw) && !isNonEmployer(raw) && employerKeys(raw).length > 0;
}

// Two employer strings are the same employer when they share a name.
export function sameEmployer(a: string | null, b: string | null): boolean {
  const keys = employerKeys(a);
  return employerKeys(b).some((k) => keys.includes(k));
}

const ABBREVIATIONS: Record<string, string[]> = {
  swe: ["software", "engineer"],
  sde: ["software", "engineer"],
  sdet: ["software", "engineer", "test"],
  ml: ["machine", "learning"],
  ai: ["ai"],
  assoc: ["associate"],
  sr: ["senior"],
  jr: ["junior"],
  eng: ["engineer"],
  engineering: ["engineer"],
  engineers: ["engineer"],
  intern: ["intern"],
  internship: ["intern"],
  i: ["1"],
  ii: ["2"],
  iii: ["3"],
};

// "Interview" is what the mail is about, not part of the title: "Jr. AI Engineer Interview" is the
// Junior AI Engineer role.
const STOP = new Set(["the", "a", "an", "of", "and", "for", "to", "in", "at", "with", "role", "position", "job", "new", "grad", "interview"]);

// Spring/Summer/Fall/Winter and years distinguish separate openings of the same title,
// so they must never be dropped as noise.
const TERM = new Set(["spring", "summer", "fall", "autumn", "winter"]);

export function roleTokens(raw: string | null): string[] {
  if (!raw) return [];
  const withoutReq = raw
    .toLowerCase()
    // "(Req #R-00001)", "#1234", "REQ-77", "job id 123": identifiers, not the title.
    .replace(/\(?\b(req(uisition)?|job\s*id|id)\b[\s#:.-]*[a-z0-9-]*\)?/g, " ")
    .replace(/#\s*[a-z0-9-]+/g, " ")
    .replace(/\b[a-z]?-?\d{4,}\b/g, (m) => (/^(19|20)\d\d$/.test(m) ? m : " "));
  const words = withoutReq.replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (const w of words) {
    if (STOP.has(w) || STOP.has(singular(w))) continue;
    const expanded = ABBREVIATIONS[w] ?? [singular(w)];
    out.push(...expanded);
  }
  return [...new Set(out)];
}

// "Fellows" is "Fellow", "Engineers" is "Engineer". Both sides of a comparison go through this, so a
// rough cut is enough; "ss", "us" and "is" endings and short words are left alone.
function singular(word: string): string {
  return word.length > 3 && /[^sui]s$/.test(word) ? word.slice(0, -1) : word;
}

// Parts of a title joined by " - ", " | " or ": ".
const segmentsOf = (raw: string) => raw.split(/\s+[-\u2013\u2014|]\s+|\s*\|\s*|:\s+/).map((s) => s.trim()).filter(Boolean);

// How alike two roles count when one is the other's title behind a requisition code and a department,
// or followed by the city it is in.
const TITLE_BEHIND_PREFIX = 0.9;
const TITLE_BEFORE_LOCATION = 0.9;

// Tags a job board puts on a title to sell it, and how the job is worked. Neither names a different
// opening: "Data Scientist - Remote" and "Data Scientist (Hiring Now!)" are both "Data Scientist".
const SELLING_TAG = /[([]\s*(hiring now|now hiring|actively hiring|urgent(ly hiring)?|immediate (joiners?|start|hire)|apply now)\s*!*\s*[)\]]/gi;
const WORK_MODE_TAG = /\(\s*(fully |100% )?(remote|hybrid|on-?site|in[- ]office)(\s*[-,/]?\s*(us|usa|united states))?\s*\)/gi;
const NOISE_SEGMENT = /^(\(?\s*(fully |100% )?(remote|hybrid|on-?site|in[- ]office)(\s*[-,(]?\s*(us|usa|united states)\)?)?\s*\)?|urgent(ly hiring)?|hiring now|now hiring|immediate joiners?)\s*!*$/i;

// The test named after the role it is for: "Kestrel Fellows Coding Assessment (Industry Coding Assessment)"
// is about "Kestrel Fellows". Only when a title is left over.
const ASSESSMENT_TAIL = /\s+(\((?=[^)]*\b(assessment|coding test|coding challenge|online test)\b)[^)]*\)\s*)?$|\s+((coding|technical|online|skills?|industry|take-?home)\s+)*(assessment|coding test|coding challenge|online test)$/i;

function withoutAssessmentName(raw: string): string {
  let out = raw;
  for (let i = 0; i < 3; i++) {
    const next = out.replace(ASSESSMENT_TAIL, "").trim();
    if (next === out) break;
    out = next;
  }
  return out.length > 0 ? out : raw;
}

function withoutTitleNoise(raw: string): string {
  const tagless = withoutAssessmentName(raw).replace(SELLING_TAG, " ").replace(WORK_MODE_TAG, " ").replace(/\s+/g, " ").trim();
  const kept = segmentsOf(tagless).filter((s) => !NOISE_SEGMENT.test(s));
  return kept.length > 0 ? kept.join(" - ") : tagless;
}

const US_STATES = new Set("al ak az ar ca co ct de dc fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy".split(" "));

// "Saint Paul, MN", "Austin, TX, USA", "USA".
function isLocation(segment: string): boolean {
  if (/^(usa?|united states( of america)?)$/i.test(segment)) return true;
  const m = segment.match(/^[a-z][a-z .'-]*,\s*([a-z]{2})(,\s*(usa?|united states))?$/i);
  return m !== null && US_STATES.has(m[1].toLowerCase());
}

// "Software Engineer, Platform - Saint Paul, MN, USA" is "Software Engineer, Platform" with its city
// after it. Only when the other side names no place: two different cities are two openings.
function titleBeforeLocation(longer: string, shorter: string): boolean {
  const long = segmentsOf(longer);
  const short = segmentsOf(shorter);
  const extra = long.length - short.length;
  if (extra < 1 || !long.slice(short.length).every(isLocation)) return false;
  const want = roleTokens(shorter);
  if (want.length < 2) return false;
  const head = new Set(roleTokens(long.slice(0, short.length).join(" - ")));
  return head.size === want.length && want.every((t) => head.has(t));
}

// "20417 IT - NWHS - Data Platform Architect - AI Engineer" is the title "Data Platform Architect -
// AI Engineer" behind a requisition code and a department. The title must be the whole
// tail of the longer role and have at least three words, and at least two segments must sit in front
// of it: one segment is a team ("Security - Software Engineer Intern"), which tells openings apart.
function titleBehindPrefix(longer: string, shorter: string): boolean {
  const long = segmentsOf(longer);
  const short = segmentsOf(shorter);
  if (long.length - short.length < 2) return false;
  const want = roleTokens(shorter);
  if (want.length < 3) return false;
  const tail = new Set(roleTokens(long.slice(long.length - short.length).join(" ")));
  return tail.size === want.length && want.every((t) => tail.has(t));
}

// 0..1. Different term or year is a hard 0: Spring 2027 and Summer 2026 are two roles.
const PHD = /\bph\.?\s?d\b/i;
const plainWords = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(singular).join(" ");

export function roleSimilarity(rawA: string | null, rawB: string | null): number {
  const a = rawA && withoutTitleNoise(rawA);
  const b = rawB && withoutTitleNoise(rawB);
  let ta = roleTokens(a);
  let tb = roleTokens(b);
  // A title of nothing but stop words ("New Grads") matches only the same words on the other side.
  if (ta.length === 0 || tb.length === 0) return ta.length === 0 && tb.length === 0 && a && b && plainWords(a) === plainWords(b) ? 1 : 0;

  const isTerm = (x: string) => TERM.has(x) || /^(19|20)\d\d$/.test(x);
  const termOf = (t: string[]) => t.filter(isTerm).sort().join("|");
  const termA = termOf(ta);
  const termB = termOf(tb);
  if (termA && termB && termA !== termB) return 0;
  // Only one side names the cohort ("2027 Kestrel Fellow" and "Kestrel Fellows"): the other just left
  // it out, so it does not count against the match. Two different cohorts stay a hard 0 above.
  if (termA && !termB) ta = ta.filter((x) => !isTerm(x));
  if (termB && !termA) tb = tb.filter((x) => !isTerm(x));

  const sa = new Set(ta);
  const sb = new Set(tb);
  const inter = [...sa].filter((x) => sb.has(x)).length;
  const union = new Set([...sa, ...sb]).size;
  // An internship and a full-time job with the same title are two openings: a rejection for the
  // internship must never close the job. Checked before the prefix and city rules can match.
  const isIntern = (t: string[]) => t.some((x) => x === "intern" || x === "internship" || x === "coop");
  if (isIntern(ta) !== isIntern(tb)) return Math.min(inter / union, 0.45);
  // A PhD opening is posted apart from the same title without it, and each gets its own rejection.
  if (PHD.test(a ?? "") !== PHD.test(b ?? "")) return Math.min(inter / union, 0.45);
  if (a && b && (titleBehindPrefix(a, b) || titleBehindPrefix(b, a))) return Math.max(inter / union, TITLE_BEHIND_PREFIX);
  if (a && b && (titleBeforeLocation(a, b) || titleBeforeLocation(b, a))) return Math.max(inter / union, TITLE_BEFORE_LOCATION);
  // Each side carries a qualifier the other lacks ("Security" vs "Core Eng", "Backend" vs
  // "Frontend"): same title, different opening. Splitting is cheap, merging is not.
  if (inter < sa.size && inter < sb.size) return Math.min(inter / union, 0.45);
  return inter / union;
}
