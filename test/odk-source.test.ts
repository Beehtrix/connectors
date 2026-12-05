import { describe, expect, it } from 'vitest';
import { OdkCentralSource } from '../src/sources/odk.js';

function source(fetchImpl: typeof fetch): OdkCentralSource {
  return new OdkCentralSource({
    server: 'https://central.example.org', projectId: '1', formId: 'form',
    email: 'user@example.org', password: 'test-password', fetchImpl,
  });
}

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
}

async function read(fetchImpl: typeof fetch) {
  const rows = [];
  for await (const row of source(fetchImpl).read()) rows.push(row);
  return rows;
}

describe('OdkCentralSource response validation', () => {
  it('reads a submission and keeps its fields and timestamp', async () => {
    const calls: string[] = [];
    const rows = await read(async (url) => {
      calls.push(String(url));
      return calls.length === 1
        ? json({ token: 'session' })
        : json({ value: [{ __id: 'one', __system: { submissionDate: '2026-01-02T03:04:05Z' }, name: 'Amina' }] });
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'one', submittedAt: new Date('2026-01-02T03:04:05Z'), fields: { name: 'Amina' } });
  });

  it('rejects an authentication response without a token', async () => {
    await expect(read(async () => json({}))).rejects.toThrow(/authentication returned a response in an unexpected shape/);
  });

  it('rejects a malformed submission', async () => {
    let calls = 0;
    await expect(read(async () => ++calls === 1
      ? json({ token: 'session' })
      : json({ value: [{ __id: 'one', __system: 'invalid' }] }),
    )).rejects.toThrow(/unexpected shape/);
  });
});
