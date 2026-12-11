import type { HttpClient } from '../http/client.js';

export interface DealSourceContext {
  http: HttpClient;
  env: Record<string, string | undefined>;
}

/** A raw community post before code/rebate extraction and relevance filtering. */
export interface RawDealPost {
  title: string;
  url: string;
  postedAt: string;
  /** Title + body text used for code/rebate extraction. */
  text: string;
  score?: number;
  community?: string;
}

export interface DealSource {
  readonly id: string;
  readonly name: string;
  readonly homepage: string;
  readonly notes?: string;
  search(query: string, ctx: DealSourceContext): Promise<RawDealPost[]>;
}
