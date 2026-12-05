import { z } from 'zod';
import type { Submission } from '@harambee-aid/core';
import { SourceError, parseSubmissionTime, type SubmissionSource } from './source.js';
import { flattenFields, secureSourceOrigin } from './remote.js';

export interface OdkCentralSourceOptions {
  server: string;
  projectId: string;
  formId: string;
  email: string;
  password: string;
  pageSize?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const MAX_TIMEOUT_MS = 2_147_483_647;

const submissionSchema = z.looseObject({
  __id: z.string(),
  __system: z.looseObject({ submissionDate: z.unknown().optional() }).optional(),
});
const sessionSchema = z.object({ token: z.string().min(1) });

// ODK Central OData response with @odata.nextLink for pagination
const pageSchema = z.object({
  '@odata.nextLink': z.string().optional(),
  value: z.array(submissionSchema),
});

// ODK Central uses __id as the submission identifier and __system/submissionDate as the timestamp
// Group questions come through with / separated paths (e.g., household/name)
export class OdkCentralSource implements SubmissionSource {
  private readonly origin: string;
  private readonly projectId: string;
  private readonly formId: string;
  private readonly email: string;
  private readonly password: string;
  private readonly pageSize: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private sessionToken: string | null = null;

  constructor(opts: OdkCentralSourceOptions) {
    this.origin = secureSourceOrigin(opts.server, 'odk');
    this.projectId = opts.projectId;
    this.formId = opts.formId;
    this.email = opts.email;
    this.password = opts.password;
    this.pageSize = opts.pageSize ?? 500;
    const timeoutMs = opts.timeoutMs ?? 30_000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new SourceError(
        `odk timeoutMs must be an integer between 1 and ${MAX_TIMEOUT_MS}, got ${String(timeoutMs)}`,
      );
    }
    this.timeoutMs = timeoutMs;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async *read(): AsyncIterable<Submission> {
    await this.authenticate();
    
    const first = new URL(
      `/v1/projects/${encodeURIComponent(this.projectId)}/forms/${encodeURIComponent(this.formId)}.svc/Submissions`,
      this.origin,
    );
    first.searchParams.set('$top', String(this.pageSize));

    const now = new Date();
    const seen = new Set<string>();
    let url: string | null = first.toString();
    while (url) {
      if (seen.has(url) || seen.size >= 10_000) {
        throw new SourceError('odk pagination repeated a link or exceeded 10000 pages');
      }
      seen.add(url);
      const page = await this.fetchPage(url);
      for (const record of page.value) {
        const rawId = record.__id;
        const submissionDate = record.__system?.submissionDate;
        yield {
          id: rawId,
          submittedAt: parseSubmissionTime(submissionDate, now),
          fields: flattenFields(record),
        };
      }
      url = page['@odata.nextLink'] ? new URL(page['@odata.nextLink'], url).toString() : null;
    }
  }

  private async authenticate(): Promise<void> {
    const url = new URL('/v1/sessions', this.origin);
    const signal = AbortSignal.timeout(this.timeoutMs);
    
    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ email: this.email, password: this.password }),
        redirect: 'manual',
        signal,
      });
    } catch (err) {
      if (signal.aborted) {
        throw new SourceError(`odk at ${this.origin} did not answer within ${this.timeoutMs} ms`);
      }
      throw new SourceError(`cannot reach odk at ${this.origin}: ${(err as Error).message}`);
    }

    if (res.status === 401) {
      throw new SourceError('odk rejected the credentials');
    }
    if (!res.ok) {
      throw new SourceError(`odk authentication failed (http ${res.status})`);
    }

    const data = sessionSchema.safeParse(await res.json().catch(() => null));
    if (signal.aborted) {
      throw new SourceError(`odk at ${this.origin} did not answer within ${this.timeoutMs} ms`);
    }
    if (!data.success) throw new SourceError('odk authentication returned a response in an unexpected shape');
    this.sessionToken = data.data.token;
  }

  private async fetchPage(url: string): Promise<z.infer<typeof pageSchema>> {
    if (new URL(url).origin !== this.origin) {
      throw new SourceError('odk pagination pointed at a different host, refusing to follow it');
    }

    const signal = AbortSignal.timeout(this.timeoutMs);
    const timedOut = (): SourceError =>
      new SourceError(`odk at ${this.origin} did not answer within ${this.timeoutMs} ms`);

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        headers: { 
          Authorization: `Bearer ${this.sessionToken}`, 
          Accept: 'application/json',
        },
        redirect: 'manual',
        signal,
      });
    } catch (err) {
      if (signal.aborted) throw timedOut();
      throw new SourceError(`cannot reach odk at ${this.origin}: ${(err as Error).message}`);
    }

    if (res.status === 401 || res.status === 403) {
      throw new SourceError('odk rejected the session token');
    }
    if (res.status === 404) {
      throw new SourceError(`odk project ${this.projectId} or form ${this.formId} not found on ${this.origin}`);
    }
    if (!res.ok) {
      throw new SourceError(`odk request failed (http ${res.status})`);
    }

    const parsed = pageSchema.safeParse(await res.json().catch(() => null));
    if (signal.aborted) throw timedOut();
    if (!parsed.success) {
      throw new SourceError('odk returned a response in an unexpected shape');
    }
    return parsed.data;
  }
}
