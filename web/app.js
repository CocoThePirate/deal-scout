// deal-scout dashboard — vanilla JS, no build step, no third-party code.
// Everything that came from a store or forum is inserted with textContent (never innerHTML).

const $ = (sel, root = document) => root.querySelector(sel);

/** Tiny hyperscript helper: h('a', { href, class: 'x', onclick }, 'text', child) */
function h(tag, attrs = {}, ...children) {
  const el = document.createElementNS(tag === 'svg' || attrs.__svg ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml', tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === '__svg' || v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.setAttribute('class', v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style') el.style.cssText = v; // CSSOM, allowed by our CSP (style attributes are not)
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const s = (tag, attrs = {}, ...children) => h(tag, { ...attrs, __svg: true }, ...children);

/** Only ever link to http(s) URLs. */
function safeUrl(u) {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const fmt = (n) => (n == null || Number.isNaN(n) ? '—' : money.format(n));
const VERDICT = { great: 'Great Deal', fair: 'Fair Price', inflated: 'Inflated', unknown: 'No data' };
const COND = { new: 'New', 'open-box': 'Open-Box', refurbished: 'Refurbished', used: 'Used', unknown: '' };

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: opts.body ? { 'content-type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = h('textarea', {}, text);
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast(`Copied ${text}`);
}

function copyButton(code) {
  return h('button', { class: 'small', type: 'button', title: `Copy ${code}`, onclick: () => copy(code) }, 'Copy');
}

// ------------------------------------------------------------------ tabs
function showTab(name) {
  for (const t of document.querySelectorAll('.tab')) t.setAttribute('aria-selected', String(t.dataset.tab === name));
  for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== `tab-${name}`;
  if (name === 'watchlist') loadWatchlist();
  if (name === 'history') loadTracked();
  history.replaceState(null, '', `#${name}`);
}
for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => showTab(t.dataset.tab));

// ------------------------------------------------------------------ meta
const storeNames = new Map();
const storeName = (id) => storeNames.get(id) || id;

async function loadMeta() {
  try {
    const meta = await api('/api/meta');
    for (const st of meta.stores) storeNames.set(st.id, st.name);
    const m = $('#meta');
    m.replaceChildren(
      h('span', { class: 'pill' }, `${meta.stores.length} stores`),
      meta.demo
        ? h('span', { class: 'pill promo', title: 'Answers come from bundled fixture snapshots, not live stores' }, 'demo data')
        : h('span', { class: meta.respectRobots ? 'pill good' : 'pill bad', title: 'robots.txt enforcement' }, meta.respectRobots ? 'robots.txt respected' : 'robots.txt ignored'),
      h('span', {}, `v${meta.version}`),
    );
  } catch {
    /* non-fatal */
  }
}

// ------------------------------------------------------------------ search
const examples = ['Sony WH-1000XM5', 'Keychron Q1 Pro', 'Garmin Forerunner 265', 'Nintendo Switch OLED'];
$('#examples').replaceChildren(
  ...examples.map((e) =>
    h('button', { type: 'button', onclick: () => { $('#q').value = e; runSearch(e); } }, e),
  ),
);

let currentSource = null;

function chip(id, name) {
  return h('span', { class: 'chip pending', id: `src-${id}` }, h('span', { class: 'dot' }), name);
}

function updateChip(report) {
  const el = document.getElementById(`src-${report.id}`);
  if (!el) return;
  el.className = `chip ${report.status}`;
  const detail = (report.status === 'ok' || report.status === 'empty') && !report.message ? `${report.count}` : report.message || report.status;
  el.title = detail;
  el.replaceChildren(h('span', { class: 'dot' }), `${report.name} · ${detail}`);
}

function runSearch(query) {
  if (currentSource) currentSource.close();
  const link = new URLSearchParams({ q: query });
  if ($('#condition').value === 'any') link.set('condition', 'any');
  history.replaceState(null, '', `?${link}${location.hash}`);
  const btn = $('#search-btn');
  btn.disabled = true;
  btn.replaceChildren(h('span', { class: 'spinner' }), ' Searching…');
  $('#empty-state').hidden = true;
  $('#results').hidden = true;

  const params = new URLSearchParams({ q: query, condition: $('#condition').value, deals: $('#deals').checked ? '1' : '0' });
  const es = new EventSource(`/api/search/stream?${params}`);
  currentSource = es;
  const done = () => {
    es.close();
    currentSource = null;
    btn.disabled = false;
    btn.textContent = 'Compare prices';
  };

  es.addEventListener('start', (ev) => {
    const data = JSON.parse(ev.data);
    const src = $('#sources');
    src.hidden = false;
    src.replaceChildren(
      ...data.stores.map((st) => chip(st.id, st.name)),
      ...($('#deals').checked ? data.dealSources.map((d) => chip(d.id, d.name)) : []),
      ...(data.tracked || []).map((t) => chip(t.id, `⌖ ${t.name}`)),
    );
  });
  es.addEventListener('progress', (ev) => {
    const e = JSON.parse(ev.data);
    if (e.type === 'store' || e.type === 'deal-source') updateChip(e.report);
    if (e.type === 'tracked') updateChip({ ...e.report, name: `⌖ ${e.report.name}` });
  });
  es.addEventListener('result', (ev) => {
    renderResult(JSON.parse(ev.data));
    done();
  });
  es.addEventListener('failure', (ev) => {
    toast(JSON.parse(ev.data).message);
    done();
  });
  es.onerror = () => {
    if (currentSource === es) {
      toast('Connection to the local server was lost');
      done();
    }
  };
}

$('#search-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('#q').value.trim();
  if (q) runSearch(q);
});

function renderVerdict(result) {
  const a = result.assessment;
  const best = result.best;
  const v = $('#verdict');
  v.className = `verdict ${a.verdict}`;
  v.replaceChildren(
    h('div', { class: 'label' }, VERDICT[a.verdict]),
    h(
      'div',
      {},
      h('div', { class: 'headline' }, best ? `${fmt(best.effectivePrice)} at ${best.storeName}` : 'No matching offers found'),
      h('ul', {}, ...a.reasons.map((r) => h('li', {}, r))),
    ),
    h(
      'div',
      { class: 'score' },
      h('div', { class: 'num' }, `${a.score}`),
      h('div', { class: 'muted' }, `deal score · ${a.confidence} confidence`),
      h('div', { class: 'meter' }, h('span', { style: `width:${a.score}%` })),
    ),
  );
}

function offerCard(l, isBest) {
  const url = safeUrl(l.url);
  const pills = [];
  if (l.tracked) pills.push(h('span', { class: 'pill tracked', title: 'From a product page you track' }, '⌖ Tracked page'));
  if (l.inStock === true) pills.push(h('span', { class: 'pill good' }, 'In stock'));
  else if (l.inStock === false) pills.push(h('span', { class: 'pill bad' }, 'Sold out'));
  if (COND[l.condition]) pills.push(h('span', { class: 'pill' }, COND[l.condition]));
  for (const p of l.promos.slice(0, 3)) pills.push(h('span', { class: 'pill promo', title: p }, p)); // CSS ellipsis keeps it on one line

  return h(
    'article',
    { class: `card${isBest ? ' best' : ''}${l.inStock === false ? ' oos' : ''}` },
    isBest ? h('span', { class: 'ribbon' }, 'Best price') : null,
    h('div', { class: 'store' }, l.storeName, l.discountPct ? h('span', { class: 'off' }, `-${Math.round(l.discountPct)}%`) : null),
    h('div', { class: 'title', title: l.title }, url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, l.title) : l.title),
    h(
      'div',
      { class: 'price-row' },
      h('span', { class: 'price' }, fmt(l.effectivePrice)),
      l.originalPrice ? h('span', { class: 'was' }, fmt(l.originalPrice)) : null,
    ),
    l.couponSavings > 0 ? h('div', { class: 'note' }, `${fmt(l.price)} before ${fmt(l.couponSavings)} coupon/code`) : null,
    h('div', { class: 'pills' }, ...pills),
    l.promoCodes.length
      ? h('div', { class: 'pills' }, ...l.promoCodes.map((c) => h('span', { class: 'code', title: 'Click to copy', onclick: () => copy(c) }, c)))
      : null,
    h(
      'div',
      { class: 'actions' },
      url ? h('a', { class: 'linkbtn', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'View at store ↗') : null,
      h('button', { class: 'small', type: 'button', title: 'Add to watchlist', onclick: () => quickWatch(l) }, '☆ Watch'),
    ),
  );
}

async function quickWatch(l) {
  const query = $('#q').value.trim();
  const suggested = Math.floor(l.effectivePrice * 0.9);
  const input = prompt(`Notify me when "${query}" drops to (USD):`, String(suggested));
  if (!input) return;
  const target = Number(input.replace(/[$,]/g, ''));
  if (!(target > 0)) return toast('Please enter a valid price');
  try {
    await api('/api/watchlist', { method: 'POST', body: { query, targetPrice: target } });
    toast(`Watching "${query}" for ≤ ${fmt(target)}`);
  } catch (err) {
    toast(err.message);
  }
}

function renderCodes(container, codes, newCodes = []) {
  if (!codes.length) {
    container.replaceChildren(h('div', { class: 'empty' }, 'No promo codes found right now.'));
    return;
  }
  container.replaceChildren(
    ...codes.map((c) => {
      const url = safeUrl(c.url);
      return h(
        'div',
        { class: 'code-row' },
        h('span', { class: 'code' }, c.code),
        newCodes.includes(c.code) ? h('span', { class: 'new-tag' }, 'new') : null,
        h('span', { class: 'ctx', title: c.context || '' }, url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, c.source) : c.source, c.context ? ` — ${c.context}` : ''),
        copyButton(c.code),
      );
    }),
  );
}

function renderDeals(deals) {
  const list = $('#deals-list');
  if (!deals.length) {
    list.replaceChildren(h('div', { class: 'empty' }, 'No recent community deal posts for this product.'));
    return;
  }
  list.replaceChildren(
    ...deals.slice(0, 8).map((d) => {
      const url = safeUrl(d.url);
      return h(
        'div',
        { class: 'deal' },
        url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, d.title) : d.title,
        h(
          'div',
          { class: 'sub' },
          h('span', {}, d.community || d.sourceName),
          h('span', {}, new Date(d.postedAt).toLocaleDateString()),
          d.allTimeLow ? h('span', { class: 'pill good' }, 'All-time low') : null,
          ...d.rebates.slice(0, 2).map((r) => h('span', { class: 'pill' }, r)),
          ...d.codes.map((c) => h('span', { class: 'code', title: 'Click to copy', onclick: () => copy(c) }, c)),
        ),
      );
    }),
  );
}

function renderResult(result) {
  $('#results').hidden = false;
  renderVerdict(result);
  $('#offer-count').textContent = `(${result.listings.length} matching)`;
  const cards = $('#cards');
  if (result.listings.length) {
    cards.replaceChildren(...result.listings.map((l) => offerCard(l, result.best && l.url === result.best.url)));
  } else {
    cards.replaceChildren(
      h('div', { class: 'empty' }, 'No store returned a matching listing. Check the store chips above — some sites block automated requests or disallow them in robots.txt.'),
    );
  }
  renderCodes($('#codes'), result.promoCodes, result.newPromoCodes);
  renderDeals(result.deals);
  const f = $('#filtered');
  f.hidden = result.rejected.length === 0;
  f.querySelector('summary').textContent = `Filtered out (${result.rejected.length}) — accessories, other models, outliers`;
  $('#filtered-list').replaceChildren(
    ...result.rejected.map((r) => h('li', {}, `${r.listing.storeName}: ${r.listing.title} — ${fmt(r.listing.price)} `, h('em', {}, `(${r.reason})`))),
  );
}

// ------------------------------------------------------------------ watchlist
const openPages = new Set();

function pagesRow(w) {
  const list = h(
    'div',
    { class: 'pages' },
    ...(w.trackedUrls.length
      ? w.trackedUrls.map((t) => {
          const url = safeUrl(t.url);
          const status = !t.lastStatus ? 'not checked yet' : t.lastStatus === 'ok' ? `${fmt(t.lastPrice)}` : `${t.lastStatus}${t.lastMessage ? `: ${t.lastMessage}` : ''}`;
          return h(
            'div',
            { class: 'page-item' },
            url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', title: t.url }, t.url) : h('span', {}, t.url),
            h('span', { class: t.lastStatus === 'ok' ? 'pill good' : 'pill' }, status),
            h('button', { class: 'small', type: 'button', onclick: () => removePage(t) }, 'Remove'),
          );
        })
      : [h('div', { class: 'muted' }, 'No tracked pages. Paste a product page URL from any store (Walmart, Target, B&H, …):')]),
  );
  const input = h('input', { type: 'url', placeholder: 'https://www.walmart.com/ip/…', 'aria-label': 'Product page URL' });
  const add = h(
    'form',
    {
      class: 'page-add',
      onsubmit: async (e) => {
        e.preventDefault();
        if (!input.value.trim()) return;
        try {
          await api('/api/tracked-urls', { method: 'POST', body: { query: w.query, url: input.value.trim() } });
          toast('Page added — it will be checked on the next search or check');
          loadWatchlist();
        } catch (err) {
          toast(err.message);
        }
      },
    },
    input,
    h('button', { class: 'small', type: 'submit' }, 'Add page'),
  );
  return h('tr', { class: 'pages-row' }, h('td', { colspan: '8' }, list, add));
}

async function removePage(t) {
  try {
    await api(`/api/tracked-urls/${t.id}`, { method: 'DELETE' });
    toast('Page removed');
    loadWatchlist();
  } catch (err) {
    toast(err.message);
  }
}

async function loadWatchlist() {
  const items = await api('/api/watchlist').catch((e) => (toast(e.message), []));
  const wrap = $('#watch-table');
  if (!items.length) {
    wrap.replaceChildren(h('div', { class: 'empty' }, 'Your watchlist is empty. Add a product and a target price above.'));
    return;
  }
  wrap.replaceChildren(
    h(
      'table',
      {},
      h(
        'thead',
        {},
        h('tr', {}, h('th', {}, 'Item'), h('th', { class: 'num' }, 'Target'), h('th', { class: 'num' }, 'Last best'), h('th', {}, 'Store'), h('th', {}, 'Checked'), h('th', {}, 'Pages'), h('th', {}, 'ntfy'), h('th', {})),
      ),
      h(
        'tbody',
        {},
        ...items.flatMap((w) => {
          const hit = w.lastBestPrice != null && w.lastBestPrice <= w.targetPrice;
          const url = safeUrl(w.lastBestUrl);
          const open = openPages.has(w.id);
          const row = h(
            'tr',
            {},
            h('td', {}, w.query, w.condition === 'any' ? h('span', { class: 'muted' }, ' (any cond.)') : null),
            h('td', { class: 'num' }, fmt(w.targetPrice)),
            h('td', { class: `num${hit ? ' hit' : ''}` }, fmt(w.lastBestPrice)),
            h('td', {}, url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, w.lastBestStore) : w.lastBestStore || '—'),
            h('td', {}, w.lastCheckedAt ? new Date(w.lastCheckedAt).toLocaleString() : 'never'),
            h(
              'td',
              {},
              h(
                'button',
                {
                  class: 'small',
                  type: 'button',
                  'aria-expanded': String(open),
                  'aria-label': `${open ? 'Hide' : 'Show'} tracked pages (${w.trackedUrls.length})`,
                  title: 'Exact product pages checked for this item',
                  onclick: () => {
                    if (openPages.has(w.id)) openPages.delete(w.id);
                    else openPages.add(w.id);
                    loadWatchlist();
                  },
                },
                `${open ? '▾' : '▸'} ${w.trackedUrls.length}`,
              ),
            ),
            h('td', {}, w.ntfyTopic ? 'on' : '—'),
            h(
              'td',
              {},
              h(
                'div',
                { class: 'row-actions' },
                h('button', { class: 'small', onclick: () => { showTab('search'); $('#q').value = w.query; runSearch(w.query); } }, 'Search'),
                h('button', { class: 'small', onclick: () => { showTab('history'); selectHistory(w.query); } }, 'History'),
                h('button', { class: 'small', onclick: () => removeWatch(w) }, 'Remove'),
              ),
            ),
          );
          return open ? [row, pagesRow(w)] : [row];
        }),
      ),
    ),
  );
}

async function removeWatch(w) {
  if (!confirm(`Stop watching "${w.query}"?`)) return;
  try {
    await api(`/api/watchlist/${w.id}`, { method: 'DELETE' });
    toast('Removed');
    loadWatchlist();
  } catch (err) {
    toast(err.message);
  }
}

$('#watch-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    await api('/api/watchlist', {
      method: 'POST',
      body: {
        query: fd.get('query'),
        targetPrice: Number(fd.get('targetPrice')),
        ntfyTopic: fd.get('ntfyTopic') || null,
        condition: fd.get('condition'),
        urls: String(fd.get('urls') || '').split(/\s+/).map((u) => u.trim()).filter(Boolean),
      },
    });
    e.target.reset();
    toast('Added to watchlist');
    loadWatchlist();
  } catch (err) {
    toast(err.message);
  }
});

$('#check-all').addEventListener('click', async () => {
  const btn = $('#check-all');
  const status = $('#check-status');
  btn.disabled = true;
  status.replaceChildren(h('span', { class: 'spinner' }), ' Checking every item (this is throttled per store, so it can take a minute)…');
  try {
    const results = await api('/api/watchlist/check', { method: 'POST', body: { dryRun: $('#dry-run').checked } });
    const hits = results.filter((r) => r.hit).length;
    const sent = results.filter((r) => r.notified).length;
    const details = results
      .map((r) => `${r.item.query}: ${r.best ? `${fmt(r.best.effectivePrice)} at ${r.best.storeName}` : r.error || 'no price'}`)
      .join(' · ');
    const dry = $('#dry-run').checked ? ' (dry run — nothing sent, watchlist not updated)' : '';
    status.textContent = `Checked ${results.length} item(s), ${hits} at/below target${sent ? `, ${sent} notification(s) sent` : ''}${dry}. ${details}`;
    loadWatchlist();
  } catch (err) {
    status.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

// ------------------------------------------------------------------ history
let historySelectWanted = null;

async function loadTracked() {
  const data = await api('/api/tracked').catch(() => ({ tracked: [], watchlist: [] }));
  const names = new Map();
  for (const t of data.tracked) names.set(t.queryKey, t.query);
  for (const w of data.watchlist) if (!names.has(w.queryKey)) names.set(w.queryKey, w.query);
  const sel = $('#history-select');
  if (!names.size) {
    sel.replaceChildren(h('option', {}, 'No history yet'));
    $('#chart').replaceChildren(h('div', { class: 'empty' }, 'Search for a product to start building its price history.'));
    $('#history-stats').replaceChildren();
    return;
  }
  sel.replaceChildren(...[...names.values()].map((q) => h('option', { value: q }, q)));
  if (historySelectWanted) {
    const match = [...names.values()].find((q) => q.toLowerCase() === historySelectWanted.toLowerCase());
    if (match) sel.value = match;
    historySelectWanted = null;
  }
  loadHistory();
}

function selectHistory(query) {
  historySelectWanted = query;
  loadTracked();
}

$('#history-select').addEventListener('change', loadHistory);
$('#history-days').addEventListener('change', loadHistory);

async function loadHistory() {
  const q = $('#history-select').value;
  if (!q) return;
  const days = $('#history-days').value;
  const data = await api(`/api/history?${new URLSearchParams({ q, days })}`).catch((e) => (toast(e.message), null));
  if (!data) return;
  const latest = data.daily[data.daily.length - 1];
  const stat = (k, v) => h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v));
  $('#history-stats').replaceChildren(
    stat('Latest best', latest ? fmt(latest.price) : '—'),
    stat(`${data.days}-day low`, fmt(data.stats.low)),
    stat('Typical (median)', fmt(data.stats.median)),
    stat('Target', fmt(data.target)),
    stat('Days tracked', String(data.stats.samples)),
  );
  renderChart($('#chart'), data.daily, data.target);
  $('#history-table').replaceChildren(
    data.daily.length
      ? h(
          'table',
          {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Day'), h('th', { class: 'num' }, 'Best'), h('th', {}, 'Store'))),
          h('tbody', {}, ...data.daily.slice(-10).reverse().map((d) => h('tr', {}, h('td', {}, d.day), h('td', { class: `num${d.price === data.stats.low ? ' hit' : ''}` }, fmt(d.price)), h('td', {}, storeName(d.store))))),
        )
      : h('div', { class: 'empty' }, 'No data in this window.'),
  );
  renderCodes($('#history-codes'), data.codes);
}

function renderChart(container, daily, target) {
  if (daily.length === 0) {
    container.replaceChildren(h('div', { class: 'empty' }, 'No price history in this window yet.'));
    return;
  }
  const W = 900;
  const H = 300;
  const pad = { l: 56, r: 16, t: 16, b: 28 };
  const prices = daily.map((d) => d.price);
  let lo = Math.min(...prices, target ?? Infinity);
  let hi = Math.max(...prices, target ?? -Infinity);
  const span = hi - lo || hi * 0.1 || 1;
  lo = Math.max(0, lo - span * 0.12);
  hi = hi + span * 0.12;
  const t0 = Date.parse(daily[0].day);
  const t1 = Date.parse(daily[daily.length - 1].day);
  const x = (day) => pad.l + (t1 === t0 ? (W - pad.l - pad.r) / 2 : ((Date.parse(day) - t0) / (t1 - t0)) * (W - pad.l - pad.r));
  const y = (p) => pad.t + (1 - (p - lo) / (hi - lo)) * (H - pad.t - pad.b);

  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Daily best price chart' });
  for (let i = 0; i <= 4; i++) {
    const p = lo + ((hi - lo) * i) / 4;
    svg.append(s('line', { class: 'grid', x1: pad.l, x2: W - pad.r, y1: y(p), y2: y(p) }), s('text', { class: 'axis', x: pad.l - 8, y: y(p) + 4, 'text-anchor': 'end' }, `$${Math.round(p)}`));
  }
  const ticks = daily.length > 2 ? [daily[0], daily[Math.floor(daily.length / 2)], daily[daily.length - 1]] : daily;
  for (const d of ticks) svg.append(s('text', { class: 'axis', x: x(d.day), y: H - 8, 'text-anchor': 'middle' }, d.day.slice(5)));

  const pts = daily.map((d) => [x(d.day), y(d.price)]);
  const line = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
  if (pts.length > 1) {
    svg.append(s('path', { class: 'area', d: `${line} L${pts[pts.length - 1][0].toFixed(1)},${H - pad.b} L${pts[0][0].toFixed(1)},${H - pad.b} Z` }));
  }
  svg.append(s('path', { class: 'line', d: line }));
  if (target) {
    svg.append(
      s('line', { class: 'target', x1: pad.l, x2: W - pad.r, y1: y(target), y2: y(target) }),
      s('text', { class: 'target-label', x: W - pad.r - 4, y: y(target) - 6, 'text-anchor': 'end' }, `target ${fmt(target)}`),
    );
  }
  const low = Math.min(...prices);
  daily.forEach((d, i) => {
    if (d.price === low || i === daily.length - 1) svg.append(s('circle', { class: d.price === low ? 'low' : 'dot', cx: pts[i][0], cy: pts[i][1], r: 4 }));
  });

  const hover = s('line', { class: 'hover-line', y1: pad.t, y2: H - pad.b, x1: -10, x2: -10 });
  svg.append(hover);
  const tip = h('div', { class: 'tooltip', hidden: true });
  svg.addEventListener('mousemove', (ev) => {
    const rect = svg.getBoundingClientRect();
    const mx = ((ev.clientX - rect.left) / rect.width) * W;
    let best = 0;
    pts.forEach(([px], i) => {
      if (Math.abs(px - mx) < Math.abs(pts[best][0] - mx)) best = i;
    });
    const d = daily[best];
    hover.setAttribute('x1', pts[best][0]);
    hover.setAttribute('x2', pts[best][0]);
    tip.hidden = false;
    tip.textContent = `${d.day} · ${fmt(d.price)} · ${storeName(d.store)}`;
    tip.style.left = `${(pts[best][0] / W) * rect.width + 12}px`;
    tip.style.top = `${(pts[best][1] / H) * rect.height + 12}px`;
  });
  svg.addEventListener('mouseleave', () => {
    tip.hidden = true;
    hover.setAttribute('x1', -10);
    hover.setAttribute('x2', -10);
  });
  container.replaceChildren(svg, tip);
}

// ------------------------------------------------------------------ boot
loadMeta();
const initial = location.hash.replace('#', '');
if (['watchlist', 'history'].includes(initial)) showTab(initial);
// Shareable links: /?q=Sony+WH-1000XM5&condition=any runs that search on load.
const linkParams = new URLSearchParams(location.search);
const linkQuery = (linkParams.get('q') || '').trim().slice(0, 200);
if (linkQuery && !['watchlist', 'history'].includes(initial)) {
  if (linkParams.get('condition') === 'any') $('#condition').value = 'any';
  $('#q').value = linkQuery;
  runSearch(linkQuery);
}
