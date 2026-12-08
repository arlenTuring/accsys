import dns from 'node:dns';
import https from 'node:https';
import type { LookupOptions } from 'node:dns';

/**
 * ISS-004: 專用 Google API 網路連線與 DNS 別名解析（絕不覆寫全域 `dns.lookup`）。
 * 將容易在部分網路環境發生 IPv6／Anycast 逾時的 Google API 子網域，
 * 僅在專屬 `https.Agent` 內透過未經污染的原生 `dns.lookup` 解析至 `www.googleapis.com` 節點，
 * 同時保留原始 `Host` 與 TLS SNI (`servername`) 憑證驗證。
 */
const GOOGLE_API_ALIAS_HOSTS = new Set([
  'docs.googleapis.com',
  'sheets.googleapis.com',
  'slides.googleapis.com',
  'gmail.googleapis.com',
  'oauth2.googleapis.com',
  'iamcredentials.googleapis.com',
  'aiplatform.googleapis.com',
]);

export function resolveGoogleApiLookupHost(hostname: string): string {
  const clean = hostname.trim().toLowerCase();
  if (GOOGLE_API_ALIAS_HOSTS.has(clean) || clean.endsWith('-aiplatform.googleapis.com')) {
    return 'www.googleapis.com';
  }
  return hostname;
}

const nativeDnsLookup = dns.lookup.bind(dns);

export const googleApiLookup: NonNullable<https.AgentOptions['lookup']> = (
  hostname,
  options,
  callback,
) => {
  const targetHost = resolveGoogleApiLookupHost(hostname);
  const opts: LookupOptions =
    typeof options === 'number'
      ? { family: options || 4 }
      : { ...(options ?? {}), family: options?.family ?? 4, verbatim: false };
  const invoke = nativeDnsLookup as unknown as (
    host: string,
    lookupOpts: LookupOptions,
    cb: typeof callback,
  ) => void;
  invoke(targetHost, opts, callback);
};

let sharedGoogleHttpsAgent: https.Agent | null = null;

export function getGoogleHttpsAgent(): https.Agent {
  if (!sharedGoogleHttpsAgent) {
    sharedGoogleHttpsAgent = new https.Agent({
      keepAlive: true,
      lookup: googleApiLookup,
    });
  }
  return sharedGoogleHttpsAgent;
}

function isMockedGlobalFetch(): boolean {
  const fn = globalThis.fetch as unknown as Record<string, unknown> | undefined;
  return Boolean(fn && ('mock' in fn || '_isMockFunction' in fn));
}

function normalizeHeadersRecord(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((v, k) => {
      out[k] = v;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      out[k] = v;
    }
    return out;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined) out[k] = String(v);
  }
  return out;
}

function bodyToBuffer(body: BodyInit | null | undefined): Buffer | null {
  if (body == null) return null;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  return null;
}

/**
 * 專供 Google API (`docs` / `sheets` / `slides` / `gmail` / `oauth2`) 使用的 `fetch` 包裝：
 * - 若測試環境以 `vi.fn()` mock `globalThis.fetch`，直接委派給 `globalThis.fetch`；
 * - 若目標主機不需別名解析（如 `www.googleapis.com`），直接使用原生 `globalThis.fetch`；
 * - 若目標主機需別名解析，使用專屬 `getGoogleHttpsAgent()` 發送 HTTPS 請求，不影響同行程任何其他連線。
 */
export async function googleApiFetch(
  input: string | URL,
  init?: RequestInit,
): Promise<Response> {
  if (isMockedGlobalFetch()) {
    return globalThis.fetch(input, init);
  }

  let parsed: URL;
  try {
    parsed = input instanceof URL ? input : new URL(String(input));
  } catch {
    return globalThis.fetch(input, init);
  }

  if (
    parsed.protocol !== 'https:' ||
    resolveGoogleApiLookupHost(parsed.hostname) === parsed.hostname
  ) {
    return globalThis.fetch(input, init);
  }

  const payload = bodyToBuffer(init?.body ?? null);
  if (init?.body != null && payload === null) {
    return globalThis.fetch(input, init);
  }

  const headers = normalizeHeadersRecord(init?.headers);
  if (payload && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
    headers['Content-Length'] = String(payload.byteLength);
  }

  return new Promise<Response>((resolve, reject) => {
    const req = https.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: init?.method ?? 'GET',
        headers,
        servername: parsed.hostname,
        agent: getGoogleHttpsAgent(),
        signal: init?.signal ?? undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer | Uint8Array) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const resHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) {
              for (const item of v) resHeaders.append(k, item);
            } else if (typeof v === 'string') {
              resHeaders.set(k, v);
            }
          }
          resolve(
            new Response(new Uint8Array(buf), {
              status: res.statusCode ?? 200,
              statusText: res.statusMessage ?? '',
              headers: resHeaders,
            }),
          );
        });
        res.on('error', reject);
      },
    );

    req.on('error', reject);
    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}
