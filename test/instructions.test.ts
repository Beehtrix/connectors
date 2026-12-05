import type { Transfer } from '@harambee-aid/core';
import { parse } from 'csv-parse/sync';
import { describe, expect, it } from 'vitest';
import {
  buildInstructionsCsv,
  InstructionsError,
  MAX_PAYMENTS,
  type InstructionOptions,
} from '../src/sdp/instructions.js';

const transfer = (id: string, extra: Record<string, string> = {}, amount = '12.50'): Transfer => ({
  beneficiary: {
    submissionId: id,
    phone: `+25471234567${id}`,
    verification: '1990-04-12',
    ...extra,
  },
  amount,
});

const phoneRules: InstructionOptions = { contact: 'PHONE_NUMBER', verification: true };

describe('buildInstructionsCsv', () => {
  it('writes the columns the platform expects, one row per transfer', () => {
    const csv = buildInstructionsCsv([transfer('1'), transfer('2', {}, '30.00')], phoneRules);
    expect(csv).toBe(
      'phone,id,amount,verification,paymentID\n' +
        '+254712345671,1,12.50,1990-04-12,1\n' +
        '+254712345672,2,30.00,1990-04-12,2\n',
    );
  });

  it('uses an email column for email programs', () => {
    const t = transfer('1', { email: 'amina@example.org' });
    const csv = buildInstructionsCsv([t], { contact: 'EMAIL', verification: true });
    expect(csv.split('\n')[0]).toBe('email,id,amount,verification,paymentID');
    expect(csv.split('\n')[1]).toBe('amina@example.org,1,12.50,1990-04-12,1');
  });

  it('leaves out the verification column when the program has none', () => {
    const csv = buildInstructionsCsv([transfer('1')], { contact: 'PHONE_NUMBER', verification: false });
    expect(csv).toBe('phone,id,amount,paymentID\n+254712345671,1,12.50,1\n');
  });

  it('can be read back by a csv parser', () => {
    const csv = buildInstructionsCsv([transfer('1'), transfer('2')], phoneRules);
    const rows = parse(csv, { columns: true }) as Record<string, string>[];
    expect(rows.map((r) => r['paymentID'])).toEqual(['1', '2']);
    expect(rows[0]).toEqual({
      phone: '+254712345671',
      id: '1',
      amount: '12.50',
      verification: '1990-04-12',
      paymentID: '1',
    });
  });

  it('keeps a pin that starts with zero as text', () => {
    const csv = buildInstructionsCsv([transfer('1', { verification: '0042' })], phoneRules);
    expect(csv).toContain(',0042,');
  });

  it('quotes values that need it', () => {
    const csv = buildInstructionsCsv([transfer('1', { verification: 'A,"B"' })], phoneRules);
    expect(csv).toContain('"A,""B"""');
    const rows = parse(csv, { columns: true }) as Record<string, string>[];
    expect(rows[0]?.['verification']).toBe('A,"B"');
  });
});

describe('buildInstructionsCsv problems', () => {
  const fails = (transfers: Transfer[], pattern: RegExp, rules: InstructionOptions = phoneRules) =>
    expect(() => buildInstructionsCsv(transfers, rules)).toThrow(pattern);

  it('refuses an empty list', () => {
    fails([], /no transfers/);
  });

  it('refuses a repeated submission', () => {
    fails([transfer('1'), transfer('1')], /appears twice/);
  });

  it('refuses ids over 64 characters', () => {
    fails([transfer('x'.repeat(65))], /longer than 64/);
    expect(() => buildInstructionsCsv([transfer('x'.repeat(64))], phoneRules)).not.toThrow();
  });

  it('refuses ids the platform would change by trimming', () => {
    fails([transfer(' 7')], /submission id " 7" has whitespace/);
    fails([transfer('7 ')], /submission id "7 " has whitespace/);
    fails([transfer('\t7')], /submission id "\\t7" has whitespace/);
    fails([transfer('7\t')], /submission id "7\\t" has whitespace/);
    fails([transfer('7\u00a0')], /has whitespace/);
  });

  it('accepts ids with space inside and characters the platform does not trim', () => {
    expect(() => buildInstructionsCsv([transfer('7 8')], phoneRules)).not.toThrow();
    expect(() => buildInstructionsCsv([transfer('\ufeff7')], phoneRules)).not.toThrow();
  });

  it('refuses a missing contact or verification value', () => {
    fails([transfer('1', { phone: '' })], /no phone/);
    fails([transfer('1', { verification: '' })], /no verification/);
    fails([transfer('1')], /no email/, { contact: 'EMAIL', verification: true });
  });

  it('refuses amounts the platform would reject', () => {
    for (const bad of ['0', '0.00', '-5', 'ten', '1.12345678']) {
      fails([transfer('1', {}, bad)], /submission 1/);
    }
  });

  it('throws its own error type', () => {
    expect(() => buildInstructionsCsv([], phoneRules)).toThrow(InstructionsError);
  });

  it('accepts the most the platform takes and refuses one more', () => {
    const many = (n: number): Transfer[] =>
      Array.from({ length: n }, (_, i) => ({
        beneficiary: { submissionId: String(i + 1), phone: '+254712345678', verification: '1990-04-12' },
        amount: '1.00',
      }));

    expect(buildInstructionsCsv(many(MAX_PAYMENTS), phoneRules).split('\n')).toHaveLength(MAX_PAYMENTS + 2);
    expect(() => buildInstructionsCsv(many(MAX_PAYMENTS + 1), phoneRules)).toThrow(
      /at most 10000 payments in one disbursement and this batch has 10001/,
    );
  });
});
