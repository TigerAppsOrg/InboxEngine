/**
 * Princeton LISTSERV web-archive client (https://lists.princeton.edu/cgi-bin/wa).
 *
 * TypeScript port of the scraper TigerInbox and The Forum shared (listserv_client.py). One
 * persistent session re-authenticates on expiry; nothing here sends mail. The archive account
 * should be subscribed NOMAIL so it can read archives without receiving list traffic.
 */
import { XMLParser } from 'fast-xml-parser';
import { parseArchiveHeaders, type HeaderIdentity } from '../core/identity.ts';
import { isValidListName } from '../core/listservs.ts';
import { cleanMediaUrl } from '../core/media.ts';
import { PREVIEW_LIMITS } from '../flyers/types.ts';
import { stripListservSessions } from '../core/session-urls.ts';
import { parseAddress } from '../core/sender.ts';

export const LISTSERV_BASE = 'https://lists.princeton.edu/cgi-bin/wa';
const USER_AGENT = 'InboxEngine/0.1 (+https://tigerapps.org)';

export type ArchiveItem = {
  /** LISTSERV archive message key (A2=…). */
  archiveId: string;
  listserv: string;
  subject: string;
  authorName: string;
  authorEmail: string;
  date: string;
  /** RSS description: a possibly-truncated HTML preview. */
  previewHtml: string;
  /** Archive URL with session parameters removed. */
  url: string;
};

export type ArchiveMessage = {
  headers: HeaderIdentity;
  bodyHtml: string;
  bodyPlain: string | null;
  attachments: { url: string; type: string }[];
};

export class ListservError extends Error {}
class UnsafeArchiveRedirect extends Error {}

/** Strip LISTSERV session parameters (X, Y, P) from a URL. */
export function cleanArchiveUrl(url: string): string {
  try {
    const u = new URL(url, LISTSERV_BASE);
    for (const key of [...u.searchParams.keys()])
      if (['X', 'Y', 'P'].includes(key.toUpperCase())) u.searchParams.delete(key);
    return u.toString();
  } catch {
    return url;
  }
}

export class ListservClient {
  private cookie = '';
  private auth = '';
  private lastRequest = 0;
  constructor(
    private readonly email = process.env.LISTSERV_EMAIL || '',
    private readonly password = process.env.LISTSERV_PASSWORD || '',
    private readonly minIntervalMs = 150
  ) {}

  get configured() {
    return !!(this.email && this.password);
  }

  /** Bounded binary downloads; credentials remain in memory, redirects are never followed. */
  async downloadAttachment(locator: string, signal: AbortSignal, maxBytes: number = PREVIEW_LIMITS.fileBytes): Promise<Buffer> {
    if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > PREVIEW_LIMITS.fileBytes) throw new ListservError('Invalid attachment byte limit');
    const clean = cleanMediaUrl(locator);
    if (!clean || new URL(clean).origin !== 'https://lists.princeton.edu' || !new URL(clean).searchParams.has('A3'))
      throw new ListservError('Unsupported attachment origin or locator');
    try {
      if (!this.auth) await this.login(signal);
      for (let attempt = 0; attempt < 2; attempt++) {
        signal.throwIfAborted();
        const response = await fetch(`${clean}&${this.auth}`, { redirect: 'manual', signal,
          headers: { Cookie: this.cookie, 'User-Agent': USER_AGENT } });
        if ((response.status >= 300 && response.status < 400) || Number(response.headers.get('content-length') || 0) > maxBytes) {
          await response.body?.cancel(); throw new Error();
        }
        if (!response.ok && response.status !== 401 && response.status !== 403) { await response.body?.cancel(); throw new Error(); }
        const reader = response.body?.getReader();
        if (!reader) throw new Error();
        const chunks: Buffer[] = [];
        let size = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxBytes) throw new Error();
            chunks.push(Buffer.from(value));
          }
        } catch (error) { await reader.cancel(); throw error; }
        const bytes = Buffer.concat(chunks);
        const html = /text\/html/i.test(response.headers.get('content-type') ?? '') || /^\s*<(?:!doctype|html)/i.test(bytes.subarray(0, 100).toString());
        if (html || response.status === 401 || response.status === 403) {
          if (attempt === 0 && (response.status === 401 || response.status === 403 || /login required|name=["']?LOGIN|log in/i.test(bytes.toString('utf8')))) {
            await this.login(signal); continue;
          }
          throw new Error();
        }
        return bytes;
      }
    } catch { throw new ListservError('Attachment download failed or exceeded limits'); }
    throw new ListservError('Attachment session could not be renewed');
  }

  async login(signal?: AbortSignal): Promise<void> {
    if (!this.configured) throw new ListservError('LISTSERV_EMAIL and LISTSERV_PASSWORD are required');
    const body = new URLSearchParams({ LOGIN1: '', Y: this.email, p: this.password, e: 'Log In', X: '' });
    const res = await fetch(LISTSERV_BASE, {
      method: 'POST',
      body,
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000)
    });
    const page = await res.text();
    const cookie = res.headers
      .getSetCookie()
      .map((c) => /WALOGIN=([^;]+)/.exec(c)?.[1])
      .find(Boolean);
    const token = /X=([A-F0-9]{16,})/.exec(page)?.[1];
    if (!cookie || !token) throw new ListservError('LISTSERV login failed; check LISTSERV_EMAIL/LISTSERV_PASSWORD');
    this.cookie = `WALOGIN=${cookie}`;
    this.auth = `X=${token}&Y=${encodeURIComponent(this.email)}`;
  }

  private async raw(url: string): Promise<{ status: number; text: string; bytes: Buffer }> {
    const wait = this.lastRequest + this.minIntervalMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        this.lastRequest = Date.now();
        let target = url;
        for (let hop = 0; hop < 4; hop++) {
          const res = await fetch(target, {
            redirect: 'manual', headers: { Cookie: this.cookie, 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(20_000)
          });
          if (res.status >= 300 && res.status < 400) {
            await res.body?.cancel();
            const location = res.headers.get('location');
            if (!location) throw new UnsafeArchiveRedirect();
            const next = new URL(location, target);
            if (next.origin !== 'https://lists.princeton.edu' || next.pathname !== '/cgi-bin/wa'
              || next.username || next.password || hop === 3) throw new UnsafeArchiveRedirect();
            for (const key of [...next.searchParams.keys()])
              if (['X', 'Y', 'PASSWORD'].includes(key.toUpperCase())) next.searchParams.delete(key);
            target = `${next.toString()}${next.search ? '&' : '?'}${this.auth}`;
            continue;
          }
          const bytes = Buffer.from(await res.arrayBuffer());
          if (res.status >= 500) throw new ListservError(`LISTSERV ${res.status}`);
          return { status: res.status, bytes, text: bytes.toString('utf8') };
        }
      } catch (error) {
        if (error instanceof UnsafeArchiveRedirect) break;
        await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      }
    }
    throw new ListservError('LISTSERV request failed');
  }

  /** Authenticated GET; logs in lazily and once more if the session expired. */
  async get(pathOrUrl: string): Promise<string> {
    let target: URL;
    try { target = new URL(pathOrUrl, LISTSERV_BASE); }
    catch { throw new ListservError('Unsupported LISTSERV origin'); }
    if (target.origin !== 'https://lists.princeton.edu' || target.pathname !== '/cgi-bin/wa' || target.username || target.password) throw new ListservError('Unsupported LISTSERV origin');
    if (!this.auth) await this.login();
    for (const key of [...target.searchParams.keys()])
      if (['X', 'Y', 'PASSWORD'].includes(key.toUpperCase())) target.searchParams.delete(key);
    const withAuth = () => `${target.toString()}${target.search ? '&' : '?'}${this.auth}`;
    let res = await this.raw(withAuth());
    if (/Login Required/i.test(res.text)) {
      await this.login();
      res = await this.raw(withAuth());
      if (/Login Required/i.test(res.text)) throw new ListservError('LISTSERV session could not be renewed');
    }
    return res.text;
  }

  /** Newest-first archive listing from the list's RSS feed. */
  async fetchRss(list: string, limit = 300): Promise<ArchiveItem[]> {
    if (!isValidListName(list)) throw new ListservError(`Invalid list name: ${list}`);
    const xml = await this.get(`?RSS&L=${list}&v=2.0&LIMIT=${Math.max(1, Math.min(limit, 50_000))}`);
    const parsed = new XMLParser({ ignoreAttributes: true, processEntities: true, htmlEntities: true }).parse(xml);
    const raw = parsed?.rss?.channel?.item;
    const items: Record<string, unknown>[] = Array.isArray(raw) ? raw : raw ? [raw] : [];
    if (!items.length && !/<rss/i.test(xml))
      throw new ListservError(`${list}: archive access unavailable (subscription or owner approval required)`);
    return items.flatMap((item) => {
      const link = String(item.link ?? '');
      const archiveId = /A2=([^&]+)/.exec(link)?.[1];
      if (!archiveId) return [];
      const { name, email } = parseAddress(String(item.author ?? ''));
      const date = new Date(String(item.pubDate ?? '').replace(/\s+/g, ' '));
      return [
        {
          archiveId: decodeURIComponent(archiveId),
          listserv: list,
          subject: String(item.title ?? '').trim() || '(No subject)',
          authorName: name,
          authorEmail: email,
          date: Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString(),
          previewHtml: String(item.description ?? ''),
          url: cleanArchiveUrl(link)
        }
      ];
    });
  }

  /** Show full original headers on message pages (needed for cross-post identity). */
  async enableFullHeaders(): Promise<void> {
    await this.get('?PREF&0=GLOBAL_HEADER&1=b');
  }

  /** Full message: original headers, the text/html part (or text/plain), and attachments. */
  async fetchMessage(archiveUrl: string): Promise<ArchiveMessage | null> {
    const page = await this.get(archiveUrl);
    const headers = parseArchiveHeaders(page);
    const attachments: { url: string; type: string }[] = [];
    const seen = new Set<string>();
    for (const m of page.matchAll(/href="(\/cgi-bin\/wa\?A3=[^"]+)"[^>]*>([^<]+)<\/a>/g)) {
      const url = `https://lists.princeton.edu${m[1].replace(/&amp;/g, '&')}`;
      if (seen.has(url)) continue;
      seen.add(url);
      attachments.push({ url, type: m[2].trim() });
    }
    const htmlPart = attachments.find((a) => a.type.includes('text/html'));
    if (htmlPart) {
      const bodyHtml = await this.get(htmlPart.url.replace('&header=1', ''));
      return { headers, bodyHtml: stripListservSessions(bodyHtml), bodyPlain: null, attachments: attachments.map((a) => ({ ...a, url: cleanMediaUrl(a.url) ?? cleanArchiveUrl(a.url) })) };
    }
    const plainPart = attachments.find((a) => a.type.includes('text/plain'));
    if (plainPart) {
      const bodyPlain = await this.get(plainPart.url.replace('&header=1', ''));
      const escaped = bodyPlain.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return { headers, bodyHtml: stripListservSessions(`<pre>${escaped}</pre>`), bodyPlain: stripListservSessions(bodyPlain), attachments: attachments.map((a) => ({ ...a, url: cleanMediaUrl(a.url) ?? cleanArchiveUrl(a.url) })) };
    }
    return null;
  }
}
