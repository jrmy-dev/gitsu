import { appSettings, type DateFormat } from '../stores/appStore';

export type { DateFormat };

// The instant of the ISO example, so every option shows the same moment. The locale formats are rendered
// by the formatter the app uses (formatTimestamp, hoisted), in the system's locale.
const EXAMPLE_SECS = new Date(2026, 9, 13, 14, 5).getTime() / 1000;

export const DATE_FORMATS: { id: DateFormat; label: string }[] = [
  { id: 'relative', label: 'Relative (3h ago)' },
  { id: 'date', label: `Date (${formatTimestamp(EXAMPLE_SECS, { format: 'date' })})` },
  { id: 'datetime', label: `Date and time (${formatTimestamp(EXAMPLE_SECS, { format: 'datetime' })})` },
  { id: 'iso', label: 'ISO 8601 (2026-10-13 14:05)' },
  { id: 'custom', label: 'Custom pattern' },
];

/** `short`: a narrow column (blame), time of day dropped from absolute formats. */
export type DateVariant = 'full' | 'short';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n: number, len = 2) => String(n).padStart(len, '0');

// Longest tokens first so `MMMM` never matches as `MM` + `MM`. `[...]` is literal text.
const TOKEN_RE = /\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|hh|h|mm|ss|A|a/g;

/** Formats `d` (local time) with a pattern such as `YYYY-MM-DD HH:mm` or `ddd D MMM [at] h:mm A`. */
export function formatPattern(d: Date, pattern: string): string {
  return pattern.replace(TOKEN_RE, (token, literal: string | undefined) => {
    if (literal !== undefined) return literal;
    const h12 = d.getHours() % 12 || 12;
    switch (token) {
      case 'YYYY': return pad(d.getFullYear(), 4);
      case 'YY': return pad(d.getFullYear() % 100);
      case 'MMMM': return MONTHS[d.getMonth()];
      case 'MMM': return MONTHS[d.getMonth()].slice(0, 3);
      case 'MM': return pad(d.getMonth() + 1);
      case 'M': return String(d.getMonth() + 1);
      case 'DD': return pad(d.getDate());
      case 'D': return String(d.getDate());
      case 'dddd': return DAYS[d.getDay()];
      case 'ddd': return DAYS[d.getDay()].slice(0, 3);
      case 'HH': return pad(d.getHours());
      case 'H': return String(d.getHours());
      case 'hh': return pad(h12);
      case 'h': return String(h12);
      case 'mm': return pad(d.getMinutes());
      case 'ss': return pad(d.getSeconds());
      case 'A': return d.getHours() < 12 ? 'AM' : 'PM';
      case 'a': return d.getHours() < 12 ? 'am' : 'pm';
      default: return token;
    }
  });
}

export function formatRelative(secs: number, nowSecs: number): string {
  const diff = Math.floor(nowSecs - secs);
  if (diff < 0) return formatPattern(new Date(secs * 1000), 'YYYY-MM-DD');
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d ago`;
  if (diff < 86400 * 365) return `${Math.floor(diff / (86400 * 30))}mo ago`;
  return `${Math.floor(diff / (86400 * 365))}y ago`;
}

export interface DateFormatOptions {
  format: DateFormat;
  /** Pattern of the `custom` format; empty falls back to ISO. */
  custom?: string;
  variant?: DateVariant;
  nowSecs?: number;
  /** BCP 47 locale for the locale formats; undefined = the system's. */
  locale?: string;
}

/** Pure formatter behind `formatDate` (unix seconds). */
export function formatTimestamp(secs: number, opts: DateFormatOptions): string {
  if (!secs) return '';
  const d = new Date(secs * 1000);
  const short = opts.variant === 'short';
  switch (opts.format) {
    case 'relative':
      return formatRelative(secs, opts.nowSecs ?? Date.now() / 1000);
    case 'date':
      return d.toLocaleDateString(opts.locale, { year: 'numeric', month: 'short', day: 'numeric' });
    case 'datetime':
      return short
        ? d.toLocaleDateString(opts.locale, { year: '2-digit', month: 'short', day: 'numeric' })
        : d.toLocaleString(opts.locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    case 'custom':
      if (opts.custom?.trim()) return formatPattern(d, opts.custom);
      return formatPattern(d, short ? 'YYYY-MM-DD' : 'YYYY-MM-DD HH:mm');
    case 'iso':
    default:
      return formatPattern(d, short ? 'YYYY-MM-DD' : 'YYYY-MM-DD HH:mm');
  }
}

/** Every commit, tag and pull request date goes through here (Settings › Appearance › Dates). */
export function formatDate(secs: number, variant: DateVariant = 'full'): string {
  const s = appSettings();
  return formatTimestamp(secs, { format: s.date_format, custom: s.date_format_custom, variant });
}

/** A moment ahead (snooze end). The relative format only knows the past and gave a bare date, so a
 *  one-hour snooze read as today's date: within 48 h the time of day shows. */
export function formatUntilTimestamp(secs: number, opts: DateFormatOptions): string {
  if (opts.format !== 'relative') return formatTimestamp(secs, opts);
  const now = opts.nowSecs ?? Date.now() / 1000;
  const d = new Date(secs * 1000);
  if (secs - now >= 48 * 3600) return formatPattern(d, 'YYYY-MM-DD');
  return d.toDateString() === new Date(now * 1000).toDateString() ? formatPattern(d, 'HH:mm') : formatPattern(d, 'ddd HH:mm');
}

export function formatUntil(secs: number): string {
  const s = appSettings();
  return formatUntilTimestamp(secs, { format: s.date_format, custom: s.date_format_custom });
}

/** Tooltip companion of `formatDate`: always the exact local date and time. */
export function exactDate(secs: number): string {
  return secs ? formatPattern(new Date(secs * 1000), 'YYYY-MM-DD HH:mm:ss') : '';
}
