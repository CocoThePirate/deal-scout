/** Push notifications via ntfy (https://ntfy.sh) — free, no account needed. */

export interface NtfyMessage {
  title: string;
  message: string;
  click?: string;
  tags?: string[];
  /** 1 (min) … 5 (max). */
  priority?: 1 | 2 | 3 | 4 | 5;
}

export interface NtfyOptions {
  /** Defaults to $NTFY_SERVER or https://ntfy.sh */
  server?: string;
  /** Access token for protected topics / self-hosted servers ($NTFY_TOKEN). */
  token?: string;
  fetchImpl?: typeof fetch;
}

const TOPIC_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function validateTopic(topic: string): string {
  const t = topic.trim();
  if (!TOPIC_RE.test(t)) throw new Error(`Invalid ntfy topic "${topic}" (use 1-64 letters, digits, "-" or "_")`);
  return t;
}

/** Publish using ntfy's JSON API (avoids non-ASCII header problems with emoji/prices). */
export async function sendNtfy(topic: string, msg: NtfyMessage, opts: NtfyOptions = {}): Promise<void> {
  const server = (opts.server ?? process.env.NTFY_SERVER ?? 'https://ntfy.sh').replace(/\/+$/, '');
  const token = opts.token ?? process.env.NTFY_TOKEN;
  const doFetch = opts.fetchImpl ?? fetch;
  const res = await doFetch(`${server}/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({
      topic: validateTopic(topic),
      title: msg.title,
      message: msg.message,
      tags: msg.tags,
      priority: msg.priority ?? 3,
      ...(msg.click ? { click: msg.click } : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`ntfy responded with HTTP ${res.status}`);
}
