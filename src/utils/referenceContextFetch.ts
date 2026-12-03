import type {
  PersonProfile,
  ReferenceContextApiConfig,
  ReferenceContextVariant,
} from '../types/workbench';

export function buildReferenceContextUrl(
  apiConfig: Partial<ReferenceContextApiConfig>,
  month: number,
  year: number,
  domain?: string,
  personId?: string,
): string {
  const rawHost = (apiConfig.hostname || 'localhost').trim() || 'localhost';
  const hasScheme = /^https?:\/\//i.test(rawHost);
  const baseHost = hasScheme ? rawHost.replace(/\/+$/, '') : `http://${rawHost}`;
  const rawPath = (apiConfig.path || '/api/content').trim() || '/api/content';
  const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  const rawQuery = (
    apiConfig.queryTemplate || 'date={month}/{year}&variant=compact'
  ).trim();
  const normalizedDomain = (domain || '').trim().toLowerCase();
  const normalizedPersonId = (personId || '').trim();
  const resolvedVariant: ReferenceContextVariant =
    apiConfig.variant === 'baseline' ? 'baseline' : 'compact';

  let renderedQuery: string;

  if (normalizedPersonId) {
    if (/\{personId\}/i.test(rawQuery)) {
      renderedQuery = rawQuery
        .replace(/^\?/, '')
        .replace(/\{personId\}/gi, encodeURIComponent(normalizedPersonId))
        .replace(/\{month\}/gi, String(month))
        .replace(/\{year\}/gi, String(year))
        .replace(/\{variant\}/gi, encodeURIComponent(resolvedVariant));

      if (normalizedDomain) {
        if (/\{domain\}/i.test(renderedQuery)) {
          renderedQuery = renderedQuery.replace(
            /\{domain\}/gi,
            encodeURIComponent(normalizedDomain),
          );
        } else if (!/(?:^|&)domain=/i.test(renderedQuery)) {
          renderedQuery = renderedQuery
            ? `${renderedQuery}&domain=${encodeURIComponent(normalizedDomain)}`
            : `domain=${encodeURIComponent(normalizedDomain)}`;
        }
      } else {
        renderedQuery = renderedQuery
          .replace(/&?domain=\{domain\}/gi, '')
          .replace(/^&+/, '');
      }
    } else {
      // Production multi-user exact signature:
      // GET /api/content?personId=<ID>&domain=<domain>&date=<month/year>&variant=<compact|baseline>
      const parts: string[] = [`personId=${encodeURIComponent(normalizedPersonId)}`];
      if (normalizedDomain) {
        parts.push(`domain=${encodeURIComponent(normalizedDomain)}`);
      }
      parts.push(`date=${month}/${year}`);
      parts.push(`variant=${encodeURIComponent(resolvedVariant)}`);
      renderedQuery = parts.join('&');
    }
  } else {
    renderedQuery = rawQuery
      .replace(/^\?/, '')
      .replace(/\{month\}/gi, String(month))
      .replace(/\{year\}/gi, String(year))
      .replace(/\{variant\}/gi, encodeURIComponent(resolvedVariant))
      .replace(/variant=(?:compact|baseline)/i, `variant=${encodeURIComponent(resolvedVariant)}`);

    if (normalizedDomain) {
      if (/\{domain\}/i.test(renderedQuery)) {
        renderedQuery = renderedQuery.replace(
          /\{domain\}/gi,
          encodeURIComponent(normalizedDomain),
        );
      } else if (!/(?:^|&)domain=/i.test(renderedQuery)) {
        renderedQuery = renderedQuery
          ? `${renderedQuery}&domain=${encodeURIComponent(normalizedDomain)}`
          : `domain=${encodeURIComponent(normalizedDomain)}`;
      }
    } else {
      renderedQuery = renderedQuery
        .replace(/&?domain=\{domain\}/gi, '')
        .replace(/^&+/, '');
    }
  }

  try {
    const urlObj = new URL(baseHost);
    const portNum = Number(apiConfig.port);
    if (!urlObj.port && Number.isFinite(portNum) && portNum > 0 && portNum <= 65535) {
      urlObj.port = String(Math.round(portNum));
    }
    urlObj.pathname = normalizedPath;
    urlObj.search = renderedQuery ? `?${renderedQuery}` : '';
    return urlObj.toString();
  } catch {
    const portPart =
      apiConfig.port && !/:\d+$/.test(baseHost) ? `:${apiConfig.port}` : '';
    return `${baseHost}${portPart}${normalizedPath}${renderedQuery ? `?${renderedQuery}` : ''}`;
  }
}

export function buildPersonsApiUrl(
  apiConfig: Partial<ReferenceContextApiConfig>,
): string {
  const rawHost = (apiConfig.hostname || 'localhost').trim() || 'localhost';
  const hasScheme = /^https?:\/\//i.test(rawHost);
  const baseHost = hasScheme ? rawHost.replace(/\/+$/, '') : `http://${rawHost}`;

  try {
    const urlObj = new URL(baseHost);
    const portNum = Number(apiConfig.port);
    if (!urlObj.port && Number.isFinite(portNum) && portNum > 0 && portNum <= 65535) {
      urlObj.port = String(Math.round(portNum));
    }
    urlObj.pathname = '/api/persons';
    urlObj.search = '';
    return urlObj.toString();
  } catch {
    const portPart =
      apiConfig.port && !/:\d+$/.test(baseHost) ? `:${apiConfig.port}` : '';
    return `${baseHost}${portPart}/api/persons`;
  }
}

export function isSpaHtmlShellResponse(contentType: string, rawBody: string): boolean {
  return (
    contentType.includes('text/html') &&
    (rawBody.includes('<div id="root"') ||
      rawBody.includes('/src/main.tsx') ||
      rawBody.includes("<title>What's up") ||
      rawBody.includes('<title>Personal Assistant'))
  );
}

export function extractPlainTextResponse(contentType: string, rawBody: string): string {
  if (!contentType.includes('application/json')) {
    return rawBody;
  }
  try {
    const parsed = JSON.parse(rawBody) as unknown;
    if (typeof parsed === 'string') return parsed;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (typeof obj.content === 'string') return obj.content;
      if (typeof obj.text === 'string') return obj.text;
      if (typeof obj.data === 'string') return obj.data;
      return JSON.stringify(parsed, null, 2);
    }
  } catch {
    return rawBody;
  }
  return rawBody;
}

function normalizePersonEntry(entry: unknown, fallbackKey?: string): PersonProfile | null {
  if (typeof entry === 'string') {
    const id = entry.trim();
    return id ? { id, alias: id, label: id } : null;
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return null;
  }
  const obj = entry as Record<string, unknown>;
  const rawId =
    obj.personId ??
    obj.person_id ??
    obj.id ??
    obj.userId ??
    obj.user_id ??
    obj._id ??
    obj.username ??
    fallbackKey;
  const id =
    typeof rawId === 'string' || typeof rawId === 'number'
      ? String(rawId).trim()
      : '';
  if (!id) return null;

  const rawLabel =
    obj.label ??
    obj.alias ??
    obj.displayName ??
    obj.display_name ??
    obj.name ??
    obj.fullName ??
    obj.full_name ??
    obj.username ??
    id;
  const label =
    typeof rawLabel === 'string' || typeof rawLabel === 'number'
      ? String(rawLabel).trim() || id
      : id;

  const rawAlias = obj.alias ?? label;
  const alias =
    typeof rawAlias === 'string' || typeof rawAlias === 'number'
      ? String(rawAlias).trim() || label
      : label;

  const rawUsername = obj.username ?? obj.userName ?? obj.user_name;
  const username =
    typeof rawUsername === 'string' && rawUsername.trim()
      ? rawUsername.trim()
      : undefined;

  return {
    id,
    alias,
    label,
    ...(username ? { username } : {}),
  };
}

export function normalizePersonsPayload(raw: unknown): PersonProfile[] {
  let list: Array<{ entry: unknown; key?: string }> = [];

  if (Array.isArray(raw)) {
    list = raw.map((entry) => ({ entry }));
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const candidateArray =
      (Array.isArray(obj.persons) && obj.persons) ||
      (Array.isArray(obj.data) && obj.data) ||
      (Array.isArray(obj.users) && obj.users) ||
      (Array.isArray(obj.items) && obj.items) ||
      (Array.isArray(obj.results) && obj.results) ||
      null;

    if (candidateArray) {
      list = candidateArray.map((entry) => ({ entry }));
    } else {
      list = Object.entries(obj).map(([key, entry]) => ({ entry, key }));
    }
  }

  const deduped = new Map<string, PersonProfile>();
  for (const item of list) {
    const parsed = normalizePersonEntry(item.entry, item.key);
    if (parsed && !deduped.has(parsed.id)) {
      deduped.set(parsed.id, parsed);
    }
  }
  return Array.from(deduped.values());
}

export interface PersonsFetchSuccess {
  persons: PersonProfile[];
  url: string;
  fetchedAt: string;
  via: 'proxy' | 'browser';
}

export async function fetchPersonsFromApi({
  apiConfig,
  signal,
}: {
  apiConfig: ReferenceContextApiConfig;
  signal?: AbortSignal;
}): Promise<PersonsFetchSuccess> {
  const targetUrl = buildPersonsApiUrl(apiConfig);
  let proxyErrorMessage = `Persons endpoint is not available at ${targetUrl}.`;

  // 1. Try server-side proxy first
  try {
    const response = await fetch('/api/persons/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({ apiConfig }),
    });
    const payload = (await response.json()) as {
      persons?: PersonProfile[];
      url?: string;
      fetchedAt?: string;
      error?: string;
    };

    if (response.ok && !payload.error && Array.isArray(payload.persons)) {
      return {
        persons: payload.persons,
        url: payload.url || targetUrl,
        fetchedAt: payload.fetchedAt || new Date().toISOString(),
        via: 'proxy',
      };
    }

    if (payload.error) {
      proxyErrorMessage = payload.error;
    }
  } catch (err) {
    if (
      signal?.aborted ||
      (err instanceof DOMException && err.name === 'AbortError') ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      throw err;
    }
    if (err instanceof Error && err.message) {
      proxyErrorMessage = err.message;
    }
  }

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  // 2. Direct browser fallback (e.g. Cloud Run UI connecting to user's local localhost:3000)
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), 7000);
  try {
    const directRes = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain;q=0.8, */*;q=0.5',
      },
      signal: controller.signal,
    });

    const contentType = (directRes.headers.get('content-type') || '').toLowerCase();
    const rawBody = await directRes.text();
    if (!isSpaHtmlShellResponse(contentType, rawBody) && directRes.ok) {
      const parsed = JSON.parse(rawBody) as unknown;
      const persons = normalizePersonsPayload(parsed);
      return {
        persons,
        url: targetUrl,
        fetchedAt: new Date().toISOString(),
        via: 'browser',
      };
    }
  } catch (err) {
    if (
      signal?.aborted ||
      (err instanceof DOMException && err.name === 'AbortError') ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      throw err;
    }
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }

  throw new Error(proxyErrorMessage);
}

export interface ReferenceContextFetchSuccess {
  text: string;
  url: string;
  fetchedAt: string;
  via: 'proxy' | 'browser';
  domain?: string;
  personId?: string;
}

export async function fetchReferenceContextFromApi({
  month,
  year,
  domain,
  personId,
  apiConfig,
  signal,
}: {
  month: number;
  year: number;
  domain?: string;
  personId?: string;
  apiConfig: ReferenceContextApiConfig;
  signal?: AbortSignal;
}): Promise<ReferenceContextFetchSuccess> {
  const normalizedDomain = (domain || '').trim().toLowerCase() || undefined;
  const normalizedPersonId = (personId || '').trim() || undefined;
  const targetUrl = buildReferenceContextUrl(
    apiConfig,
    month,
    year,
    normalizedDomain,
    normalizedPersonId,
  );
  let proxyErrorMessage = `Reference Context REST endpoint is not available at ${targetUrl}.`;

  // 1. Try server-side proxy first (avoids CORS for reachable hosts)
  try {
    const response = await fetch('/api/reference-context/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        month,
        year,
        domain: normalizedDomain,
        personId: normalizedPersonId,
        apiConfig,
      }),
    });
    const payload = (await response.json()) as {
      text?: string;
      url?: string;
      fetchedAt?: string;
      domain?: string;
      personId?: string;
      error?: string;
    };

    if (response.ok && !payload.error && typeof payload.text === 'string') {
      return {
        text: payload.text,
        url: payload.url || targetUrl,
        fetchedAt: payload.fetchedAt || new Date().toISOString(),
        via: 'proxy',
        domain: payload.domain || normalizedDomain,
        personId: payload.personId || normalizedPersonId,
      };
    }

    if (payload.error) {
      proxyErrorMessage = payload.error;
    }
  } catch (err) {
    if (
      signal?.aborted ||
      (err instanceof DOMException && err.name === 'AbortError') ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      throw err;
    }
    if (err instanceof Error && err.message) {
      proxyErrorMessage = err.message;
    }
  }

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  // 2. Direct browser fallback (crucial when workbench runs in Cloud Run and the user's API runs on their local PC's localhost)
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), 7000);
  try {
    const directRes = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        Accept: 'text/plain, application/json;q=0.8, */*;q=0.5',
      },
      signal: controller.signal,
    });

    const contentType = (directRes.headers.get('content-type') || '').toLowerCase();
    const rawBody = await directRes.text();

    if (!isSpaHtmlShellResponse(contentType, rawBody) && directRes.ok) {
      const plainText = extractPlainTextResponse(contentType, rawBody);
      return {
        text: plainText,
        url: targetUrl,
        fetchedAt: new Date().toISOString(),
        via: 'browser',
        domain: normalizedDomain,
        personId: normalizedPersonId,
      };
    }
  } catch (err) {
    if (
      signal?.aborted ||
      (err instanceof DOMException && err.name === 'AbortError') ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      throw err;
    }
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }

  throw new Error(proxyErrorMessage);
}
