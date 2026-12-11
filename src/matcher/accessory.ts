/**
 * Accessory detection: searching "Sony WH-1000XM5" must not crown a $12 ear-pad
 * replacement as the best deal.
 *
 * Rules (in order):
 *  1. "… for/compatible with <brand/model>" where the product itself is not that model.
 *  2. An accessory noun (case, ear pads, keycaps, …) that sits *before* the model, or
 *     within a few words *after* it ("WH-1000XM5 Replacement Ear Pads"). Nouns deep in a
 *     long title ("…Aluminum Body, Gasket Mount") are product features, not accessories.
 *  Text after "with / includes / bundle" is ignored ("Headphones with Carrying Case").
 */
import { tokenize } from './tokens.js';

export const ACCESSORY_TERMS: readonly string[] = [
  'case', 'cases', 'cover', 'covers', 'ear pads', 'earpads', 'ear pad', 'ear cushions', 'ear cushion', 'cushion', 'cushions',
  'replacement', 'replacements', 'protector', 'screen protector', 'skin', 'skins', 'decal', 'sticker', 'stickers', 'charger',
  'cable', 'cord', 'adapter', 'adaptor', 'stand', 'mount', 'holder', 'hanger', 'hook', 'strap', 'sleeve', 'pouch', 'bag',
  'keycaps', 'keycap', 'switches', 'wrist rest', 'dust cover', 'foam', 'ear tips', 'eartips', 'headband cover', 'cleaning kit',
  'parts', 'repair kit', 'organizer', 'bumper', 'film', 'grip', 'grips', 'tips', 'cap', 'caps', 'lens cap',
];

/** Text after these words describes what's *included*, not what the product *is*. */
const INCLUDES_SPLIT = /\s(?:with|w\/|includes?|including|plus|\+|bundle|bundled|and\s+free)\s/i;
const FOR_PATTERN = /\b(?:for|fits|compatible\s+with|replacement\s+for|designed\s+for|works\s+with)\b/i;

/** How many tokens after the model an accessory noun may appear and still count. */
const AFTER_WINDOW = 3;

/** "Headphone Case", "Keyboard Cover": a product noun directly followed by an accessory noun. */
const PRODUCT_NOUNS = new Set([
  'headphone', 'headphones', 'earbuds', 'earbud', 'keyboard', 'laptop', 'camera', 'speaker', 'phone', 'tablet', 'watch',
  'console', 'controller', 'mouse', 'monitor', 'lens', 'drone', 'headset', 'ipad', 'iphone', 'kindle', 'switch',
]);

export interface AccessoryCheck {
  accessory: boolean;
  reason?: string;
}

function findSeq(tokens: string[], seq: string[]): number {
  outer: for (let i = 0; i <= tokens.length - seq.length; i++) {
    for (let k = 0; k < seq.length; k++) if (tokens[i + k] !== seq[k]) continue outer;
    return i;
  }
  return -1;
}

/** Locate where the query's anchors (brand/model/variant) sit in the token list. */
function anchorSpan(tokens: string[], anchors: string[]): { start: number; end: number } | null {
  let start = -1;
  let end = -1;
  for (let i = 0; i < tokens.length; i++) {
    let acc = '';
    for (let j = i; j < Math.min(tokens.length, i + 4); j++) {
      acc += tokens[j];
      if (anchors.includes(acc)) {
        if (start === -1) start = i;
        end = Math.max(end, j);
      }
    }
  }
  return start === -1 ? null : { start, end };
}

/**
 * @param title       listing title
 * @param queryTokens tokens of the user's query (an accessory word the user searched for is never held against a listing)
 * @param anchors     compact brand/model/variant identifiers from the query, e.g. ['sony', 'wh1000xm5']
 */
export function detectAccessory(title: string, queryTokens: string[], anchors: string[] = []): AccessoryCheck {
  const lower = ` ${title.toLowerCase()} `;
  const querySet = new Set(queryTokens);

  const forMatch = FOR_PATTERN.exec(lower);
  if (forMatch && anchors.length) {
    const beforeCompact = tokenize(lower.slice(0, forMatch.index)).join('');
    const afterCompact = tokenize(lower.slice(forMatch.index + forMatch[0].length)).slice(0, 5).join('');
    if (anchors.some((a) => afterCompact.includes(a)) && !anchors.some((a) => beforeCompact.includes(a))) {
      return { accessory: true, reason: `accessory ("${forMatch[0].trim()} …" another product)` };
    }
  }

  const head = tokenize(lower.split(INCLUDES_SPLIT)[0]);
  const span = anchorSpan(head, anchors);
  for (const term of ACCESSORY_TERMS) {
    const seq = term.split(' ');
    if (seq.every((t) => querySet.has(t))) continue;
    const at = findSeq(head, seq);
    if (at === -1) continue;
    const compound = at > 0 && PRODUCT_NOUNS.has(head[at - 1]);
    if (!span || at < span.start || at <= span.end + AFTER_WINDOW || compound) {
      return { accessory: true, reason: `accessory ("${term}")` };
    }
  }
  return { accessory: false };
}
