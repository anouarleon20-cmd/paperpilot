// Bilingual (English/Dutch) text processing shared by the lexical index, the
// offline embedder and query expansion. Documents and queries must go through the
// same functions or their terms will not line up.

const STOPWORDS = new Set(
  (
    'a an and are as at be been but by can could did do does for from had has have how i if in into is it its ' +
    'me my of on or our should so than that the their them then there these they this to too was we were what ' +
    'when where which who whom why will with would you your about after again all also any because both each ' +
    'more most no nor not only other over same some such through under until up very just get got please ' +
    // Dutch
    'de het een en van voor op te dat die in is met aan bij als om zijn er niet ook dan maar wat wij u uw je jouw ' +
    'ons onze deze dit naar door over tot nog wel meer worden wordt werd kan kunt moet mag heeft hebben was zal ' +
    'zou of hoe waar welke wie wanneer graag hierbij'
  ).split(' '),
);

/**
 * Groups of words that mean the same thing in paperwork, across English and
 * Dutch, so "when can I cancel" finds "opzegtermijn" without an embedding
 * model. Keys name the concept.
 */
export const CONCEPTS: Record<string, string[]> = {
  cancel: ['cancel', 'cancellation', 'terminate', 'termination', 'opzeggen', 'opzegging', 'opzegtermijn', 'beeindigen', 'stopzetten', 'notice'],
  contract: ['contract', 'agreement', 'overeenkomst', 'abonnement', 'subscription', 'plan', 'membership', 'lidmaatschap'],
  price: ['price', 'cost', 'fee', 'tariff', 'tarief', 'prijs', 'kosten', 'bedrag', 'amount', 'rate', 'charge', 'premie', 'premium'],
  increase: ['increase', 'rise', 'raise', 'higher', 'verhoging', 'stijging', 'duurder', 'indexering', 'indexation'],
  pay: ['pay', 'payment', 'betalen', 'betaling', 'invoice', 'factuur', 'bill', 'rekening', 'due', 'vervaldatum', 'incasso', 'debit'],
  end: ['end', 'ends', 'expire', 'expiry', 'einddatum', 'eindigt', 'looptijd', 'term', 'duration', 'until'],
  renew: ['renew', 'renewal', 'verlengen', 'verlenging', 'stilzwijgend', 'automatic', 'automatisch', 'rolling'],
  energy: ['energy', 'energie', 'electricity', 'stroom', 'gas', 'power', 'kwh', 'voorschot'],
  rent: ['rent', 'huur', 'landlord', 'verhuurder', 'tenancy', 'huurovereenkomst', 'apartment', 'woning', 'deposit', 'borg', 'waarborgsom'],
  internet: ['internet', 'wifi', 'fibre', 'fiber', 'glasvezel', 'broadband', 'mobile', 'mobiel', 'phone', 'telefoon', 'sim', 'data'],
  insurance: ['insurance', 'verzekering', 'policy', 'polis', 'coverage', 'dekking', 'deductible', 'eigen', 'risico', 'claim'],
  health: ['health', 'zorg', 'zorgverzekering', 'medical', 'doctor', 'huisarts', 'tandarts', 'dentist'],
  tax: ['tax', 'belasting', 'belastingdienst', 'aanslag', 'assessment', 'toeslag', 'allowance', 'aangifte', 'return', 'refund', 'teruggaaf'],
  salary: ['salary', 'salaris', 'loon', 'wage', 'payslip', 'loonstrook', 'gross', 'bruto', 'net', 'netto', 'income', 'inkomen'],
  object: ['object', 'objection', 'bezwaar', 'appeal', 'complaint', 'klacht', 'dispute'],
  date: ['date', 'datum', 'deadline', 'when', 'wanneer', 'uiterlijk', 'before'],
  gym: ['gym', 'sportschool', 'fitness', 'sport'],
  streaming: ['streaming', 'netflix', 'spotify', 'tv', 'series', 'films', 'music', 'muziek'],
  bank: ['bank', 'iban', 'account', 'rekening', 'rekeningnummer', 'transfer', 'overboeking'],
};

const conceptOf = new Map<string, string>();
for (const [concept, words] of Object.entries(CONCEPTS)) {
  for (const w of words) {
    const s = stem(w);
    if (!conceptOf.has(s)) conceptOf.set(s, concept);
  }
}

/** The concept a (stemmed) term belongs to, if any. */
export function conceptFor(term: string): string | undefined {
  return conceptOf.get(term);
}

/** Splits `parseHTTPRequest_v2` into `parse http request v2`. */
export function splitIdentifier(word: string): string[] {
  return word
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_\-.]+/)
    .filter(Boolean);
}

/**
 * A deliberately small suffix stripper. Porter-style stemming over-merges
 * short words ("renew"/"renewal" should meet; "rent" and "rente" should not).
 */
export function stem(word: string): string {
  let w = word.toLowerCase();
  if (w.length <= 3) return w;
  if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";
  if (w.endsWith("sses")) w = w.slice(0, -2);
  else if (w.endsWith("ing") && w.length > 5) w = undouble(w.slice(0, -3));
  else if (w.endsWith("ed") && w.length > 4) w = undouble(w.slice(0, -2));
  else if (/(ch|sh|x|z)es$/.test(w)) w = w.slice(0, -2);
  else if (w.endsWith("s") && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  // "redaction"/"redact", "migration"/"migrate".
  if (w.endsWith("tion") && w.length > 6) w = w.slice(0, -3);
  // A silent final e goes too, so "cache"/"caching" and "remove"/"removed" meet.
  if (w.endsWith("e") && w.length > 4) w = w.slice(0, -1);
  return w;
}

/** "stopp" -> "stop"; keeps "ss"/"ll" and short roots like "add". */
function undouble(w: string): string {
  return w.length > 3 && /([^aeiouls])\1$/.test(w) ? w.slice(0, -1) : w;
}

/**
 * Words of a text, lowercased and stemmed, stopwords dropped. Identifiers are
 * kept whole *and* split, so `NW-448812` style references and `ZorgPlus` still match.
 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.match(/\p{L}[\p{L}\p{N}_]*|\p{N}+\p{L}[\p{L}\p{N}]*/gu) ?? []) {
    const parts = splitIdentifier(raw);
    if (parts.length > 1) {
      const whole = raw.toLowerCase().replace(/[_-]/g, "");
      if (whole.length <= 40 && !STOPWORDS.has(whole)) out.push(whole);
    }
    for (const part of parts) {
      const lower = part.toLowerCase();
      if (lower.length < 2 || lower.length > 30 || STOPWORDS.has(lower)) continue;
      const s = stem(lower);
      out.push(s, ...decompound(s));
    }
  }
  return out;
}

// Vocabulary for splitting Dutch compounds, longest first so "verzekering" beats "zeker".
const COMPOUND_PARTS = [...new Set(Object.values(CONCEPTS).flat().map(stem))].filter((w) => w.length >= 4).sort((a, b) => b.length - a.length);

/**
 * Dutch glues nouns together: "energiecontract", "zorgverzekering",
 * "huurovereenkomst". A compound also yields its known parts, so a question
 * about an "energy contract" matches it.
 */
export function decompound(word: string): string[] {
  if (word.length < 8) return [];
  const out: string[] = [];
  for (const part of COMPOUND_PARTS) {
    if (part === word || part.length > word.length - 3) continue;
    if (word.startsWith(part)) out.push(part, stem(word.slice(part.length).replace(/^s(?=[^aeiou])/, "")));
    else if (word.endsWith(part)) out.push(part, stem(word.slice(0, -part.length).replace(/s$/, "")));
    if (out.length) break;
  }
  return out.filter((p) => p.length >= 3 && !STOPWORDS.has(p));
}

export function termFrequencies(tokens: string[]): Map<string, number> {
  const tf = new Map<string, number>();
  for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
  return tf;
}

/**
 * Query terms with weights: the question's own words at 1, and words from the
 * same concept group at a lower weight so they help recall without
 * outranking literal matches.
 */
export function expandQuery(tokens: string[], weight = 0.35): Map<string, number> {
  const weights = new Map<string, number>();
  for (const t of tokens) weights.set(t, Math.max(weights.get(t) ?? 0, 1));
  for (const t of tokens) {
    const concept = conceptFor(t);
    if (!concept) continue;
    for (const w of CONCEPTS[concept]!) {
      const s = stem(w);
      if (!weights.has(s)) weights.set(s, weight);
    }
  }
  return weights;
}
