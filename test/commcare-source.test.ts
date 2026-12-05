import { describe, expect, it } from 'vitest';
import { CommCareSource } from '../src/sources/commcare.js';

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
}

function source(fetchImpl: typeof fetch, server = 'https://commcare.example.org'): CommCareSource {
  return new CommCareSource({ server, domain: 'project', appId: 'app', username: 'user', apiKey: 'test-key', fetchImpl });
}

async function read(fetchImpl: typeof fetch) {
  const rows = [];
  for await (const row of source(fetchImpl).read()) rows.push(row);
  return rows;
}

describe('CommCareSource', () => {
  it('reads documented forms and follows relative pages with credentials', async () => {
    const calls: { url: URL; init: RequestInit | undefined }[] = [];
    const rows = await read(async (input, init) => {
      const url = new URL(String(input));
      calls.push({ url, init });
      return calls.length === 1
        ? json({ meta: { next: '/a/project/api/form/v1/?offset=1' }, objects: [
          { id: 'one', received_on: '2026-01-02T03:04:05Z', form: { household: { name: 'Amina' } } },
        ] })
        : json({ meta: { next: null }, objects: [{ id: 'two' }] });
    });
    expect(calls[0]!.url.pathname).toBe('/a/project/api/form/v1/');
    expect(calls[0]!.url.searchParams.get('app_id')).toBe('app');
    expect(new Headers(calls[0]!.init?.headers).get('authorization')).toBe('ApiKey user:test-key');
    expect(calls[0]!.init?.redirect).toBe('manual');
    expect(rows.map((row) => row.id)).toEqual(['one', 'two']);
    expect(rows[0]!.fields['form/household/name']).toBe('Amina');
    expect(rows[0]!.submittedAt).toEqual(new Date('2026-01-02T03:04:05Z'));
  });

  it('never sends credentials to a different pagination host', async () => {
    let calls = 0;
    await expect(read(async () => {
      calls++;
      return json({ meta: { next: 'https://other.example.org/page' }, objects: [] });
    })).rejects.toThrow(/different host/);
    expect(calls).toBe(1);
  });

  it('rejects unencrypted remote servers', () => {
    expect(() => source(async () => json({}), 'http://commcare.example.org')).toThrow(/requires HTTPS/);
    expect(() => source(async () => json({}), 'http://localhost:8000')).not.toThrow();
  });

  it('stops when pagination repeats a link', async () => {
    let calls = 0;
    await expect(read(async () => {
      calls++;
      return json({ meta: { next: '/a/project/api/form/v1/?offset=1' }, objects: [] });
    })).rejects.toThrow(/pagination repeated/);
    expect(calls).toBe(2);
  });
});
