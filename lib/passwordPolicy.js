// Server copy of public/src/utils/passwordPolicy.ts (generated from it). Keep the two in sync.
const COMMON_WORDS = [
  "password",
  "passwd",
  "pass",
  "admin",
  "administrator",
  "root",
  "user",
  "login",
  "welcome",
  "letmein",
  "qwerty",
  "qwertyuiop",
  "asdf",
  "asdfgh",
  "zxcvbn",
  "abc",
  "abcd",
  "abcdef",
  "iloveyou",
  "love",
  "monkey",
  "dragon",
  "master",
  "sunshine",
  "princess",
  "football",
  "baseball",
  "soccer",
  "cricket",
  "shadow",
  "superman",
  "batman",
  "trustno",
  "hello",
  "freedom",
  "whatever",
  "secret",
  "test",
  "tester",
  "testing",
  "guest",
  "demo",
  "default",
  "changeme",
  "change",
  "temp",
  "temporary",
  "access",
  "system",
  "server",
  "cloud",
  "computer",
  "internet",
  "google",
  "microsoft",
  "apple",
  "samsung",
  "facebook",
  "instagram",
  "linkedin",
  "pakistan",
  "karachi",
  "lahore",
  "islamabad",
  "india",
  "america",
  "london",
  "summer",
  "winter",
  "spring",
  "autumn",
  "monday",
  "friday",
  "january",
  "december",
  "flower",
  "starwars",
  "pokemon",
  "naruto",
  "michael",
  "jordan",
  "charlie",
  "thomas",
  "jessica",
  "ashley",
  "daniel",
  "killer",
  "hunter",
  "ranger",
  "buster",
  "tigger",
  "ginger",
  "cookie",
  "chocolate",
  "banana",
  "orange",
  "purple",
  "secure",
  "security",
  "company",
  "office",
  "manager",
  "support",
  "service",
  "account",
  "database",
  "oracle",
  "mysql",
  "atc",
  "atech",
  "atechconsult",
  "consult",
  "consulting",
  "analytical",
  "technical",
  "vps",
  "hosting",
  "windows",
  "linux",
  "ubuntu",
  "azure",
  "amazon",
  "pass word",
  "p@ssword",
  "mypassword",
  "newpassword",
  "allah",
  "jesus",
  "god",
  "angel",
  "baby",
  "family",
  "friend",
  "happy",
  "lucky",
  "money",
  "computer",
  "matrix",
  "ninja",
  "mustang",
  "harley",
  "ferrari"
];
const COMMON_SET = new Set(COMMON_WORDS.map((w) => w.replace(/[^a-z]/g, "")));
const LEET = { "@": "a", "4": "a", "0": "o", "1": "i", "!": "i", "3": "e", "$": "s", "5": "s", "7": "t", "+": "t", "8": "b", "9": "g" };
const RUNS = [
  "0123",
  "1234",
  "2345",
  "3456",
  "4567",
  "5678",
  "6789",
  "7890",
  "9876",
  "8765",
  "7654",
  "6543",
  "5432",
  "4321",
  "3210",
  "abcd",
  "bcde",
  "cdef",
  "qwer",
  "wert",
  "erty",
  "rtyu",
  "asdf",
  "sdfg",
  "dfgh",
  "zxcv",
  "xcvb",
  "1qaz",
  "qazw",
  "!@#$",
  "@#$%"
];
const SYMBOL_RE = /[!@#$%^&*(),.?":{}|<>_+\-=[\]\\/]/;
const deLeet = (s) => s.toLowerCase().split("").map((c) => LEET[c] ?? c).join("");
function findWeakness(password, ctx = {}) {
  if (!password) return "";
  const lower = password.toLowerCase();
  const leet = deLeet(password);
  const lettersOnly = leet.replace(/[^a-z]/g, "");
  const rawLetters = lower.replace(/[^a-z]/g, "");
  if (COMMON_SET.has(lettersOnly) || COMMON_SET.has(rawLetters)) return "It is built on a common word that attackers try first.";
  for (const w of COMMON_SET) {
    if (w.length >= 5 && leet.includes(w) && lettersOnly.length - w.length <= 3) return `It is built on the common word "${w}".`;
  }
  if (rawLetters.length > 0 && rawLetters.length <= 3 && password.length < 14) return "It is mostly numbers and symbols around a very short word.";
  const m = password.match(/^([A-Za-z]+)[^A-Za-z0-9]*(\d+)[^A-Za-z0-9]*$/) || password.match(/^[^A-Za-z0-9]*(\d+)[^A-Za-z0-9]*([A-Za-z]+)$/);
  if (m) {
    const word = /\d/.test(m[1]) ? m[2] : m[1];
    const digits = /\d/.test(m[1]) ? m[1] : m[2];
    const isYear = /^(19|20)\d{2}$/.test(digits);
    const isRun = RUNS.some((r) => digits.includes(r) || r.includes(digits)) || /^(\d)\1+$/.test(digits);
    if (word.length < 9 && (isYear || isRun || digits.length <= 3)) return 'It follows the "Word@123" pattern, which is easy to guess.';
  }
  const runHits = RUNS.filter((r) => lower.includes(r)).length;
  if (runHits >= 2) return "It uses keyboard or number sequences.";
  if (/(.)\1{3,}/.test(password)) return "It repeats the same character too many times.";
  const nameParts = (ctx.name || "").toLowerCase().split(/[^a-z]+/).filter((p) => p.length >= 3);
  const emailLocal = (ctx.email || "").toLowerCase().split("@")[0].replace(/[^a-z]/g, "");
  if (nameParts.some((p) => lettersOnly.includes(p))) return "It contains your name.";
  if (emailLocal.length >= 3 && lettersOnly.includes(emailLocal)) return "It contains your email address.";
  return "";
}
function evaluatePassword(password, ctx = {}) {
  const checks = {
    length: password.length >= 8,
    upper: /[A-Z]/.test(password),
    lower: /[a-z]/.test(password),
    number: /\d/.test(password),
    symbol: SYMBOL_RE.test(password)
  };
  const passed = Object.values(checks).filter(Boolean).length;
  const weakReason = findWeakness(password, ctx);
  const score = weakReason ? Math.min(passed, 2) : passed;
  return { checks, weakReason, score, strong: passed === 5 && !weakReason };
}
function passwordProblem(password, ctx = {}) {
  const e = evaluatePassword(password, ctx);
  if (!e.checks.length || !e.checks.upper || !e.checks.lower || !e.checks.number || !e.checks.symbol) {
    return "Use at least 8 characters with an uppercase letter, a lowercase letter, a number and a symbol.";
  }
  if (e.weakReason) return `This password is too easy to guess. ${e.weakReason} Try a short phrase of unrelated words.`;
  return "";
}
export {
  COMMON_WORDS,
  SYMBOL_RE,
  evaluatePassword,
  findWeakness,
  passwordProblem
};
