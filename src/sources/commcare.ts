import { z } from 'zod';
import type { Submission } from '@harambee-aid/core';
import { SourceError, parseSubmissionTime, type SubmissionSource } from './source.js';

export interface CommCareSourceOptions {
  server: string;
  domain: string;
  appId: string;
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

// CommCare uses 'id' as the submission identifier and 'received_on' as the timestamp
// Nested form answers come through with / separated paths (e.g., form/household/name)
export class CommCareSource implements SubmissionSource {
  private readonly origin: string;
  private readonly domain: string;
  private readonly appId: string;
  private readonly apiKey: string;
  private readonly pageSize: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: CommCareSourceOptions) {
    this.origin = new URL(opts.server).origin;
    this.domain = opts.domain;
    this.appId = opts.appId;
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
      `/a/${encodeURIComponent(this.domain)}/api/v0.5/form/`,
      this.origin,
    );
    first.searchParams.set('limit', String(this.pageSize));
    first.searchParams.set('app_id', this.appId);

    const now = new Date();
    let url: string | null = first.toString();
    while (url) {
      const page = await this.fetchPage(url);
      for (const record of page.objects) {
        const rawId = record['id'];
        if (typeof rawId !== 'string') {
          throw new SourceError('commcare returned a submission without an id');
        }
        yield {
          id: rawId,
          submittedAt: parseSubmissionTime(record['received_on'], now),
          fields: record,
        };
      }
      url = page.meta.next ?? null;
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
          Authorization: `ApiKey ${this.apiKey}`, 
          Accept: 'application/json',
        },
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
