// ---------------------------------------------------------------------------
// BnexusAI language handling.
//
// The model may be multilingual, but only if it is actually told which language
// to use. We detect the request language deterministically from the message
// (script + common words) and combine it with the user's saved preference. The
// result is injected into the system prompt as a directive, so the reply follows
// the user without silently translating EduProject's official terminology.
//
// This module never claims a language is supported by the model. It states a
// preference; the model still produces the answer, and callers fall back to the
// real data summary when the model is unavailable.
// ---------------------------------------------------------------------------

const OFFICIAL_TERMS = [
  'EduProject', 'EduOS', 'BnexusAI', 'Grade', 'Section', 'Semester', 'Natural Science',
  'Social Science', 'Decisive', 'report card', 'transcript', 'homeroom', 'registrar', 'academics'
];

// Script detection is the reliable part. Latin-script languages need a small
// keyword set; the saved preference always wins when the text is ambiguous.
const SCRIPT_RULES = [
  { language: 'Amharic', re: /[\u1200-\u137F]/ },
  { language: 'Arabic', re: /[\u0600-\u06FF]/ },
  { language: 'Tigrinya', re: /[\u1200-\u137F]/ },
  { language: 'Chinese', re: /[\u4E00-\u9FFF]/ },
  { language: 'Hindi', re: /[\u0900-\u097F]/ },
  { language: 'Russian', re: /[\u0400-\u04FF]/ }
];

const WORD_RULES = [
  { language: 'Afaan Oromoo', re: /\b(akkam|nagaa|baga|gargaarsa|barnoota|barataa|barsiisaa|afaan|oromoo|galatoomi)\b/i },
  { language: 'Somali', re: /\b(salaam|sidee|waan|macalim|arday|waxbarasho|mahadsanid)\b/i },
  { language: 'Swahili', re: /\b(habari|asante|karibu|mwanafunzi|mwalimu|shule|tafadhali)\b/i },
  { language: 'French', re: /\b(bonjour|merci|comment|élève|etudiant|professeur|école|s'il vous plaît|je voudrais|aide)\b/i },
  { language: 'Spanish', re: /\b(hola|gracias|cómo|estudiante|profesor|escuela|por favor|necesito|ayuda)\b/i },
  { language: 'Italian', re: /\b(ciao|grazie|come|studente|professore|scuola|per favore|aiuto)\b/i },
  { language: 'German', re: /\b(hallo|danke|wie|schüler|lehrer|schule|bitte|hilfe)\b/i }
];

function normalizeLanguage(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const lower = text.toLowerCase();
  const known = ['english', 'amharic', 'afaan oromoo', 'oromo', 'somali', 'tigrinya', 'swahili', 'french', 'spanish', 'italian', 'german', 'arabic', 'chinese', 'hindi', 'russian'];
  const hit = known.find((name) => lower === name || lower.includes(name));
  if (!hit) return text;
  if (hit === 'oromo') return 'Afaan Oromoo';
  return hit.replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Decide the reply language for one turn.
 * @param {string} message
 * @param {object} memory normalized BnexusAI memory
 * @returns {{language:string, source:'memory'|'script'|'words'|'default', officialTerms:string[]}}
 */
function replyLanguage(message, memory) {
  const preferred = normalizeLanguage(memory && memory.language);
  const text = String(message || '');

  // The user's explicit saved preference is authoritative. It is a preference,
  // not a permission, and it is re-read from the user record every turn.
  if (preferred) {
    return { language: preferred, source: 'memory', officialTerms: OFFICIAL_TERMS };
  }

  for (const rule of SCRIPT_RULES) {
    if (rule.re.test(text)) {
      // Ethiopic script is shared by Amharic and Tigrinya. Without a saved
      // preference we choose Amharic, the default official language of the
      // platform, rather than guessing.
      return { language: rule.language, source: 'script', officialTerms: OFFICIAL_TERMS };
    }
  }

  for (const rule of WORD_RULES) {
    if (rule.re.test(text)) return { language: rule.language, source: 'words', officialTerms: OFFICIAL_TERMS };
  }

  return { language: 'English', source: 'default', officialTerms: OFFICIAL_TERMS };
}

/**
 * System-prompt directive. English gets no directive: adding one would only
 * waste prefill and risk the model over-formatting normal answers.
 */
function languageDirective(language) {
  const lang = normalizeLanguage(language);
  if (!lang || lang.toLowerCase() === 'english') return '';
  return [
    `Reply in ${lang}.`,
    'Match the user\'s language naturally, including mixed-language questions.',
    `Keep official EduProject terms exactly as they are when precision matters: ${OFFICIAL_TERMS.join(', ')}.`,
    'Do not translate grade names, subject names, qualification names or report-card terminology into a different official term.',
    'Numbers, student IDs, dates and table values must stay exactly as retrieved.'
  ].join(' ');
}

module.exports = { replyLanguage, languageDirective, normalizeLanguage, OFFICIAL_TERMS };
