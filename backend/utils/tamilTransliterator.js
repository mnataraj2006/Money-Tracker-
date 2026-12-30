/**
 * Rule-based Unicode normalization, Tamil-to-Latin transliteration,
 * phonetic keying, and string similarity utilities.
 *
 * Pure and zero-dependency. Contains NO hardcoded person/business name mappings.
 * Only generic Tamil script orthography and generic financial-domain gloss words
 * (aligned with Cashly's existing CATEGORY_ALIASES) are encoded.
 */

const TAMIL_BLOCK_REGEX = /[\u0B80-\u0BFF]/;
const ZERO_WIDTH_REGEX = /[\u200B-\u200D\uFEFF]/g;

// Tamil independent vowels
const TAMIL_VOWELS = {
  '\u0B85': 'a',  // அ
  '\u0B86': 'aa', // ஆ
  '\u0B87': 'i',  // இ
  '\u0B88': 'ee', // ஈ
  '\u0B89': 'u',  // உ
  '\u0B8A': 'oo', // ஊ
  '\u0B8E': 'e',  // எ
  '\u0B8F': 'ae', // ஏ
  '\u0B90': 'ai', // ஐ
  '\u0B92': 'o',  // ஒ
  '\u0B93': 'oo', // ஓ
  '\u0B94': 'au'  // ஔ
};

// Tamil vowel signs (matras)
const TAMIL_VOWEL_SIGNS = {
  '\u0BBE': 'aa', // ா
  '\u0BBF': 'i',  // ி
  '\u0BC0': 'ee', // ீ
  '\u0BC1': 'u',  // ு
  '\u0BC2': 'oo', // ூ
  '\u0BC6': 'e',  // ெ
  '\u0BC7': 'ae', // ே
  '\u0BC8': 'ai', // ை
  '\u0BCA': 'o',  // ொ
  '\u0BCB': 'oo', // ோ
  '\u0BCC': 'au'  // ௌ
};

const TAMIL_PULLI = '\u0BCD'; // ்

// Tamil consonants
const TAMIL_CONSONANTS = {
  '\u0B95': 'k',  // க
  '\u0B99': 'ng', // ங
  '\u0B9A': 's',  // ச
  '\u0B9C': 'j',  // ஜ
  '\u0B9E': 'nj', // ஞ
  '\u0B9F': 't',  // ட
  '\u0BA3': 'n',  // ண
  '\u0BA4': 'th', // த
  '\u0BA8': 'n',  // ந
  '\u0BA9': 'n',  // ன
  '\u0BAA': 'p',  // ப
  '\u0BAE': 'm',  // ம
  '\u0BAF': 'y',  // ய
  '\u0BB0': 'r',  // ர
  '\u0BB1': 'r',  // ற
  '\u0BB2': 'l',  // ல
  '\u0BB3': 'l',  // ள
  '\u0BB4': 'zh', // ழ
  '\u0BB5': 'v',  // வ
  '\u0BB6': 'sh', // ஶ
  '\u0BB7': 'sh', // ஷ
  '\u0BB8': 's',  // ஸ
  '\u0BB9': 'h'   // ஹ
};

// Generic financial-domain gloss equivalents (NOT person/business names)
// Derived from Cashly's existing bilingual vocabulary in transcriptNormalizer.js
const GENERIC_DOMAIN_CONCEPT_GROUPS = [
  { concept: '__SALARY__', terms: ['salary', 'sambalam', 'sampalam', 'sambala', 'kooli', 'kuli', 'wages', 'paycheck', 'stipend', 'சம்பளம்', 'கூலி', 'ஊதியம்'] },
  { concept: '__RENT__', terms: ['rent', 'vaadagai', 'vadagai', 'vaadaka', 'வாடகை'] },
  { concept: '__GROCERIES__', terms: ['grocery', 'groceries', 'maligai', 'malika', 'provisions', 'மளிகை'] },
  { concept: '__VEGETABLES__', terms: ['vegetable', 'vegetables', 'veggies', 'kaikari', 'kaaikari', 'காய்கறி', 'காய்கறிகள்'] },
  { concept: '__PETROL__', terms: ['petrol', 'diesel', 'fuel', 'gas', 'பெட்ரோல்', 'டீசல்', 'எரிபொருள்'] },
  { concept: '__FOOD__', terms: ['food', 'saappadu', 'sappadu', 'sapadu', 'hotel', 'tiffin', 'dinner', 'lunch', 'breakfast', 'சாப்பாடு', 'உணவு', 'டிபன்'] },
  { concept: '__MEDICAL__', terms: ['medical', 'medicine', 'medicines', 'marundhu', 'marunthu', 'doctor', 'hospital', 'pharmacy', 'மருந்து', 'மருத்துவம்', 'மாத்திரை'] },
  { concept: '__BILLS__', terms: ['bill', 'bills', 'electricity', 'recharge', 'kattanam', 'கட்டணம்', 'மின்சாரம்', 'ரீசார்ஜ்'] },
  { concept: '__TRANSPORT__', terms: ['transport', 'bus', 'auto', 'taxi', 'train', 'ticket', 'fare', 'பஸ்', 'ஆட்டோ', 'டிக்கெட்', 'பயணம்'] },
  { concept: '__MILK__', terms: ['milk', 'paal', 'pal', 'பால்'] },
  { concept: '__TEA__', terms: ['tea', 'coffee', 'kaapi', 'kapi', 'தேநீர்', 'டீ', 'காபி'] },
  { concept: '__SNACKS__', terms: ['snacks', 'candy', 'mittai', 'கடலை மிட்டாய்', 'மிட்டாய்'] },
  { concept: '__WATER__', terms: ['water', 'thanneer', 'thanni', 'தண்ணீர்', 'தண்ணி'] },
  { concept: '__PHONE__', terms: ['phone', 'mobile', 'போன்', 'மொபைல்'] },
  { concept: '__SCHOOL__', terms: ['school', 'fees', 'fee', 'palli', 'பள்ளி', 'கட்டணம்'] },
  { concept: '__SHOP__', terms: ['shop', 'store', 'kadai', 'கடை'] },
  { concept: '__HOME__', terms: ['home', 'house', 'veedu', 'vitu', 'வீடு', 'வீட்டு'] }
];

// Lookup map: normalized term -> concept token
const DOMAIN_TERM_TO_CONCEPT = new Map();
for (const group of GENERIC_DOMAIN_CONCEPT_GROUPS) {
  for (const term of group.terms) {
    DOMAIN_TERM_TO_CONCEPT.set(normalizeText(term), group.concept);
  }
}

function containsTamil(str) {
  return typeof str === 'string' && TAMIL_BLOCK_REGEX.test(str);
}

/**
 * Unicode NFC, strips zero-width chars, lowercases, normalizes punctuation & spaces.
 * Preserves Tamil combining marks and word characters.
 */
function normalizeText(str) {
  if (typeof str !== 'string') return '';
  return str
    .normalize('NFC')
    .replace(ZERO_WIDTH_REGEX, '')
    .toLowerCase()
    .replace(/['"`’‘]/g, '')
    .replace(/[-_/\\,.;:!?()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalized form with all whitespace removed (matches "Senthilkumar" <-> "Senthil Kumar").
 */
function normalizeCompact(str) {
  return normalizeText(str).replace(/\s+/g, '');
}

/**
 * Rule-based syllable-aware Tamil Unicode -> Latin transliteration.
 * Non-Tamil characters are passed through normalized.
 */
function transliterateTamilToLatin(str) {
  if (typeof str !== 'string') return '';
  const nfc = str.normalize('NFC').replace(ZERO_WIDTH_REGEX, '');
  let out = '';

  for (let i = 0; i < nfc.length; i += 1) {
    const ch = nfc[i];
    const next = nfc[i + 1];

    // Special ligature Sri
    if (nfc.slice(i, i + 4) === '\u0BB8\u0BCD\u0BB0\u0BC0') {
      out += 'sri';
      i += 3;
      continue;
    }

    // Special conjunct Ksha
    if (nfc.slice(i, i + 3) === '\u0B95\u0BCD\u0BB7') {
      const after = nfc[i + 3];
      if (after === TAMIL_PULLI) {
        out += 'ksh';
        i += 3;
      } else if (after && TAMIL_VOWEL_SIGNS[after]) {
        out += 'ksh' + TAMIL_VOWEL_SIGNS[after];
        i += 3;
      } else {
        out += 'ksha';
        i += 2;
      }
      continue;
    }

    if (TAMIL_VOWELS[ch]) {
      out += TAMIL_VOWELS[ch];
      continue;
    }

    if (ch === '\u0B83') { // Aytham ஃ
      out += 'h';
      continue;
    }

    if (TAMIL_CONSONANTS[ch]) {
      const base = TAMIL_CONSONANTS[ch];
      if (next === TAMIL_PULLI) {
        out += base;
        i += 1;
      } else if (next && TAMIL_VOWEL_SIGNS[next]) {
        out += base + TAMIL_VOWEL_SIGNS[next];
        i += 1;
      } else {
        // Word-final consonants in Tamil loanwords often sound lightly closed,
        // still emit inherent 'a' here; phonetic key normalizes trailing 'a'.
        out += base + 'a';
      }
      continue;
    }

    if (TAMIL_VOWEL_SIGNS[ch]) {
      out += TAMIL_VOWEL_SIGNS[ch];
      continue;
    }

    if (ch === TAMIL_PULLI) {
      continue;
    }

    out += ch;
  }

  return normalizeText(out);
}

/**
 * Generates a phonetic key tolerant of Tamil/English/Tanglish pronunciation
 * differences and common spelling variations (e.g. Naitro/Nitro, Arrow/Aero,
 * கணேஷ்/Ganesh, Sambalam/Sampalam).
 */
function buildPhoneticKey(str) {
  let s = containsTamil(str) ? transliterateTamilToLatin(str) : normalizeText(str);
  if (!s) return '';

  // Remove word boundaries for phonetic comparison
  const tokens = s.split(' ').filter(Boolean).map(buildSingleTokenPhoneticKey);
  return tokens.join(' ');
}

function buildSingleTokenPhoneticKey(token) {
  let t = token.toLowerCase();
  if (!t) return '';

  // Apply vowel-glide digraphs BEFORE w->v so "ow" (arrow/yellow/window),
  // "aw" (law), "ew" (new) preserve their true vowel pronunciation.
  t = t
    .replace(/ae/g, 'e')
    .replace(/ai/g, 'i')
    .replace(/ei/g, 'i')
    .replace(/ey/g, 'i')
    .replace(/ay/g, 'e')
    .replace(/ee/g, 'i')
    .replace(/ea/g, 'i')
    .replace(/ie/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/ou/g, 'u')
    .replace(/au/g, 'o')
    .replace(/ow/g, 'o')
    .replace(/aw/g, 'o')
    .replace(/ew/g, 'u')
    .replace(/aa/g, 'a');

  // Tamil/Indian English consonant equivalences
  t = t
    .replace(/ksh/g, 'ks')
    .replace(/ph/g, 'f')
    .replace(/zh/g, 'l')
    .replace(/sh/g, 's')
    .replace(/ch/g, 's')
    .replace(/th/g, 't')
    .replace(/dh/g, 't')
    .replace(/bh/g, 'p')
    .replace(/gh/g, 'k')
    .replace(/kh/g, 'k')
    .replace(/ck/g, 'k')
    .replace(/qu/g, 'k')
    .replace(/q/g, 'k')
    .replace(/g/g, 'k')
    .replace(/d/g, 't')
    .replace(/b/g, 'p')
    .replace(/w/g, 'v')
    .replace(/z/g, 's')
    .replace(/x/g, 'ks')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k');

  // Soften remaining vowels and unify leading vowel onset (standard Metaphone rule)
  t = t
    .replace(/e/g, 'i')
    .replace(/o/g, 'u')
    .replace(/y$/g, 'i')
    .replace(/^[aeiou]/, 'a');

  // Strip trailing silent 'h' or weak inherent Tamil 'a' when longer than 2 chars
  t = t.replace(/([a-z])\1+/g, '$1');
  if (t.length > 3 && t.endsWith('a')) {
    t = t.slice(0, -1);
  }
  if (t.length > 3 && t.endsWith('h')) {
    t = t.slice(0, -1);
  }

  // Collapse repeated letters again after trimming
  t = t.replace(/([a-z])\1+/g, '$1');
  return t;
}

/**
 * Consonant-only skeleton for stronger cross-vowel phonetic recall
 * (e.g. "arrow" -> "r", "nitro" -> "ntr", "ganesh" -> "kns").
 */
function buildConsonantSkeleton(str) {
  const pk = buildPhoneticKey(str).replace(/\s+/g, '');
  if (!pk) return '';
  const first = pk[0];
  const rest = pk.slice(1).replace(/[aeiou]/g, '');
  return (first + rest).replace(/([a-z])\1+/g, '$1');
}

/**
 * Maps generic financial-domain tokens (Tamil or English) into shared concept
 * tokens while leaving proper names transliterated/phonetically keyed.
 */
function buildSemanticTokens(str) {
  const norm = normalizeText(str);
  if (!norm) return [];
  const rawTokens = norm.split(' ').filter(Boolean);

  return rawTokens.map((tok) => {
    if (DOMAIN_TERM_TO_CONCEPT.has(tok)) {
      return DOMAIN_TERM_TO_CONCEPT.get(tok);
    }
    const translit = containsTamil(tok) ? transliterateTamilToLatin(tok) : tok;
    if (DOMAIN_TERM_TO_CONCEPT.has(translit)) {
      return DOMAIN_TERM_TO_CONCEPT.get(translit);
    }
    const pk = buildSingleTokenPhoneticKey(translit);
    if (DOMAIN_TERM_TO_CONCEPT.has(pk)) {
      return DOMAIN_TERM_TO_CONCEPT.get(pk);
    }
    return pk || translit;
  });
}

/**
 * Standard Levenshtein edit distance.
 */
function levenshteinDistance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);

  for (let j = 0; j <= b.length; j += 1) prev[j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    const chA = a[i - 1];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = chA === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        prev[j] + 1,       // deletion
        curr[j - 1] + 1,   // insertion
        prev[j - 1] + cost // substitution
      );
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }

  return prev[b.length];
}

function levenshteinSimilarity(a, b) {
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshteinDistance(a, b) / maxLen;
}

/**
 * Jaro-Winkler similarity in [0, 1].
 */
function jaroWinklerSimilarity(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;

  const lenA = a.length;
  const lenB = b.length;
  const matchWindow = Math.max(0, Math.floor(Math.max(lenA, lenB) / 2) - 1);

  const matchedA = new Array(lenA).fill(false);
  const matchedB = new Array(lenB).fill(false);

  let matches = 0;
  for (let i = 0; i < lenA; i += 1) {
    const start = Math.max(0, i - matchWindow);
    const end = Math.min(i + matchWindow + 1, lenB);
    for (let j = start; j < end; j += 1) {
      if (matchedB[j]) continue;
      if (a[i] !== b[j]) continue;
      matchedA[i] = true;
      matchedB[j] = true;
      matches += 1;
      break;
    }
  }

  if (matches === 0) return 0;

  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < lenA; i += 1) {
    if (!matchedA[i]) continue;
    while (!matchedB[k]) k += 1;
    if (a[i] !== b[k]) transpositions += 1;
    k += 1;
  }

  const jaro =
    (matches / lenA + matches / lenB + (matches - transpositions / 2) / matches) / 3;

  let prefix = 0;
  const maxPrefix = Math.min(4, lenA, lenB);
  for (let i = 0; i < maxPrefix; i += 1) {
    if (a[i] === b[i]) prefix += 1;
    else break;
  }

  return jaro + prefix * 0.1 * (1 - jaro);
}

/**
 * Extracts numeric tokens present in a name (e.g. "Shop 1" vs "Shop 2").
 * Names with conflicting numeric tokens must never auto-merge!
 */
function extractNumericTokens(str) {
  const norm = normalizeText(str);
  const matches = norm.match(/\d+/g);
  return matches ? matches.sort().join(',') : '';
}

module.exports = {
  containsTamil,
  normalizeText,
  normalizeCompact,
  transliterateTamilToLatin,
  buildPhoneticKey,
  buildSingleTokenPhoneticKey,
  buildConsonantSkeleton,
  buildSemanticTokens,
  extractNumericTokens,
  levenshteinDistance,
  levenshteinSimilarity,
  jaroWinklerSimilarity
};
