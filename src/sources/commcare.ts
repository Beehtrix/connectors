import { z } from 'zod';
import type { Submission } from '@harambee-aid/core';
import { SourceError, parseSubmissionTime, type SubmissionSource } from './source.js';

export interface CommCareSourceOptions {
  server: string;
  domain: string;
  appId: string;
  username: string;
  apiKey: string;
  pageSize?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const MAX_TIMEOUT_MS = 2_147_483_647;

// CommCare API response with meta.next for pagination
const pageSchema = z.object({
  meta: z.object({
    next: z.string().nullable().optional(),
  }),
  objects: z.array(z.record(z.string(), z.unknown())),
});

function flattenFields(record: Record<string, unknown>): Record<string, unknown> {
  const fields: Record<string, unknown> = Object.assign(Object.create(null), record);
  function visit(value: unknown, path: string): void {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return;
    for (const [key, child] of Object.entries(value)) {
      const childPath = `${path}/${key}`;
      if (!Object.hasOwn(fields, childPath)) fields[childPath] = child;
      visit(child, childPath);
    }
  }
  for (const [key, value] of Object.entries(record)) visit(value, key);
  return fields;
}

export class CommCareSource implements SubmissionSource {
  private readonly origin: string;
  private readonly domain: string;
  private readonly appId: string;
  private readonly username: string;
  private readonly apiKey: string;
  private readonly pageSize: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: CommCareSourceOptions) {
    const server = new URL(opts.server);
    if (server.protocol !== 'https:' && !(server.protocol === 'http:' &&
      (server.hostname === 'localhost' || server.hostname.endsWith('.localhost') ||
        server.hostname === '127.0.0.1' || server.hostname === '[::1]'))) {
      throw new SourceError('commcare requires HTTPS except on localhost');
    }
    this.origin = server.origin;
    this.domain = opts.domain;
    this.appId = opts.appId;
    this.username = opts.username;
    this.apiKey = opts.apiKey;
    this.pageSize = opts.pageSize ?? 100;
    const timeoutMs = opts.timeoutMs ?? 30_000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new SourceError(
        `commcare timeoutMs must be an integer between 1 and ${MAX_TIMEOUT_MS}, got ${String(timeoutMs)}`,
      );
    }
    this.timeoutMs = timeoutMs;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async *read(): AsyncIterable<Submission> {
    const first = new URL(
      `/a/${encodeURIComponent(this.domain)}/api/form/v1/`,
      this.origin,
    );
    first.searchParams.set('limit', String(this.pageSize));
    first.searchParams.set('app_id', this.appId);

    const now = new Date();
    const seen = new Set<string>();
    let url: string | null = first.toString();
    while (url) {
      if (seen.has(url) || seen.size >= 10_000) {
        throw new SourceError('commcare pagination repeated a link or exceeded 10000 pages');
      }
      seen.add(url);
      const page = await this.fetchPage(url);
      for (const record of page.objects) {
        const rawId = record['id'];
        if (typeof rawId !== 'string') {
          throw new SourceError('commcare returned a submission without an id');
        }
        yield {
          id: rawId,
          submittedAt: parseSubmissionTime(record['received_on'], now),
          fields: flattenFields(record),
        };
      }
      url = page.meta.next ? new URL(page.meta.next, url).toString() : null;
    }
  }

  private async fetchPage(url: string): Promise<z.infer<typeof pageSchema>> {
    if (new URL(url).origin !== this.origin) {
      throw new SourceError('commcare pagination pointed at a different host, refusing to follow it');
    }

    const signal = AbortSignal.timeout(this.timeoutMs);
    const timedOut = (): SourceError =>
      new SourceError(`commcare at ${this.origin} did not answer within ${this.timeoutMs} ms`);

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        headers: { 
          Authorization: `ApiKey ${this.username}:${this.apiKey}`,
          Accept: 'application/json',
        },
        redirect: 'manual',
        signal,
      });
    } catch (err) {
      if (signal.aborted) throw timedOut();
      throw new SourceError(`cannot reach commcare at ${this.origin}: ${(err as Error).message}`);
    }

    if (res.status === 401 || res.status === 403) {
      throw new SourceError('commcare rejected the api key');
    }
    if (res.status === 404) {
      throw new SourceError(`commcare domain ${this.domain} or app ${this.appId} not found on ${this.origin}`);
    }
    if (!res.ok) {
      throw new SourceError(`commcare request failed (http ${res.status})`);
    }

    const parsed = pageSchema.safeParse(await res.json().catch(() => null));
    if (signal.aborted) throw timedOut();
    if (!parsed.success) {
      throw new SourceError('commcare returned a response in an unexpected shape');
    }
    return parsed.data;
  }
}
