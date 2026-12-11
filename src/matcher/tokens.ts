/**
 * Query/title tokenisation tuned for product names. Model numbers are matched on
 * token boundaries with hyphens/spaces/slashes ignored, so "WH-1000XM5", "WH1000XM5/B"
 * and "wh 1000xm5" all match — while "Q1" does NOT match "Q10".
 */

const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'a', 'an', 'of', 'in', 'by', 'to', 'on', 'new', '&']);

/** Words that denote a distinct product variant: "Q1" vs "Q1 Pro" vs "Q1 Max". */
export const VARIANT_WORDS = new Set(['pro', 'max', 'plus', 'mini', 'ultra', 'lite', 'air', 'slim', 'xl', 'se', 'neo', 'elite']);

export function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function compact(s: string): string {
  return tokenize(s).join('');
}

const hasDigit = (s: string) => /\d/.test(s);

export interface QueryProfile {
  raw: string;
  tokens: string[];
  /** Compact model identifiers, e.g. `wh1000xm5`, `q1`. Must all match. */
  models: string[];
  /** Variant words present in the query (`pro`, `max`, …). Must all match. */
  variants: string[];
  /** Remaining descriptive words (brand, product type). Soft-matched. */
  words: string[];
}

export function profileQuery(query: string): QueryProfile {
  const tokens = tokenize(query);
  const models: string[] = [];
  const modelTokens = new Set<string>();
  for (const segment of query.split(/\s+/)) {
    const c = compact(segment);
    if (c && hasDigit(c)) {
      models.push(c);
      tokenize(segment).forEach((t) => modelTokens.add(t));
    }
  }
  const variants = tokens.filter((t) => VARIANT_WORDS.has(t));
  const words = tokens.filter((t) => !STOPWORDS.has(t) && !modelTokens.has(t) && !VARIANT_WORDS.has(t));
  return { raw: query, tokens, models: [...new Set(models)], variants: [...new Set(variants)], words: [...new Set(words)] };
}

/** Every concatenation of 1–4 adjacent title tokens ("wh", "1000xm5", "wh1000xm5", …). */
export function titleIndex(tokens: string[]): Set<string> {
  const idx = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    let acc = '';
    for (let j = i; j < Math.min(tokens.length, i + 4); j++) {
      acc += tokens[j];
      idx.add(acc);
    }
  }
  return idx;
}

function wordMatches(word: string, titleTokens: string[]): boolean {
  return titleTokens.some(
    (t) => t === word || (word.length >= 4 && Math.abs(t.length - word.length) <= 2 && (t.startsWith(word) || word.startsWith(t))),
  );
}

export interface MatchResult {
  /** 0..1 weighted coverage of the query in the title. */
  score: number;
  missing: string[];
  /** A variant word right after the model number that the query did not ask for. */
  variantMismatch: string | null;
}

export function matchTitle(profile: QueryProfile, title: string): MatchResult {
  const tt = tokenize(title);
  const idx = titleIndex(tt);
  const tset = new Set(tt);
  const missing: string[] = [];
  let got = 0;
  let total = 0;

  for (const m of profile.models) {
    total += 2;
    if (idx.has(m)) got += 2;
    else missing.push(m);
  }
  for (const v of profile.variants) {
    total += 1.5;
    if (tset.has(v)) got += 1.5;
    else missing.push(v);
  }
  for (const w of profile.words) {
    total += 1;
    if (wordMatches(w, tt) || idx.has(w)) got += 1;
    else missing.push(w);
  }

  // Detect "<model> <variant>" in the title when the query didn't specify that variant.
  let variantMismatch: string | null = null;
  if (profile.models.length) {
    for (let i = 0; i < tt.length - 1 && !variantMismatch; i++) {
      const next = tt[i + 1];
      if (!VARIANT_WORDS.has(next) || profile.variants.includes(next)) continue;
      // Does a model identifier end at token i?
      let acc = '';
      for (let j = i; j >= Math.max(0, i - 3); j--) {
        acc = tt[j] + acc;
        if (profile.models.includes(acc)) {
          variantMismatch = next;
          break;
        }
      }
    }
  }

  return { score: total ? got / total : 0, missing, variantMismatch };
}
