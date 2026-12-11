/** Tiny ANSI-aware table renderer (no dependency, handles colour codes and wide glyphs). */

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;]*m/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '');
}

export function visibleWidth(s: string): number {
  let w = 0;
  for (const ch of stripAnsi(s)) {
    const cp = ch.codePointAt(0) ?? 0;
    // Treat emoji / CJK as double width.
    w += cp >= 0x1100 && (cp <= 0x115f || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0x1f300 && cp <= 0x1faff)) ? 2 : 1;
  }
  return w;
}

function pad(s: string, width: number, align: 'left' | 'right'): string {
  const gap = Math.max(0, width - visibleWidth(s));
  return align === 'right' ? ' '.repeat(gap) + s : s + ' '.repeat(gap);
}

export interface Column {
  header: string;
  align?: 'left' | 'right';
}

export function renderTable(columns: Column[], rows: string[][], opts: { border?: (s: string) => string } = {}): string {
  const border = opts.border ?? ((s: string) => s);
  const widths = columns.map((c, i) => Math.max(visibleWidth(c.header), ...rows.map((r) => visibleWidth(r[i] ?? ''))));
  const line = (l: string, m: string, r: string) => border(l + widths.map((w) => '─'.repeat(w + 2)).join(m) + r);
  const row = (cells: string[]) =>
    border('│') + cells.map((c, i) => ` ${pad(c ?? '', widths[i], columns[i].align ?? 'left')} `).join(border('│')) + border('│');
  return [
    line('┌', '┬', '┐'),
    row(columns.map((c) => c.header)),
    line('├', '┼', '┤'),
    ...rows.map(row),
    line('└', '┴', '┘'),
  ].join('\n');
}

/** Unicode sparkline for a series of numbers. */
export function sparkline(values: number[]): string {
  if (values.length === 0) return '';
  const ticks = '▁▂▃▄▅▆▇█';
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  return values.map((v) => ticks[Math.min(ticks.length - 1, Math.floor(((v - min) / span) * (ticks.length - 1)))]).join('');
}
