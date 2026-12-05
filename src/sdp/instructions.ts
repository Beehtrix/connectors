import { parseAmount, type Transfer } from '@harambee-aid/core';

export interface InstructionOptions {
  contact: 'PHONE_NUMBER' | 'EMAIL';
  verification: boolean;
}

export class InstructionsError extends Error {
  override name = 'InstructionsError';
}

// the platform caps both id columns at 64 characters
const MAX_ID_LENGTH = 64;
// and one disbursement at 10,000 payments (MaxInstructionsPerDisbursement)
export const MAX_PAYMENTS = 10_000;
const encoder = new TextEncoder();
// what Go's strings.TrimSpace removes (unicode.IsSpace). JS trim() differs: it
// also strips U+FEFF and keeps U+0085, so it is not used here
const PLATFORM_SPACE = '\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const EDGE_SPACE = new RegExp(`^[${PLATFORM_SPACE}]|[${PLATFORM_SPACE}]$`);

function field(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

// builds the file the platform takes for a disbursement. the submission id goes
// in both id columns: it is unique, and it comes back as external_payment_id on
// each payment, which is how a payment is matched to its submission later
export function buildInstructionsCsv(
  transfers: readonly Transfer[],
  opts: InstructionOptions,
): string {
  if (transfers.length === 0) throw new InstructionsError('there are no transfers to write');
  if (transfers.length > MAX_PAYMENTS) {
    throw new InstructionsError(
      `the platform takes at most ${MAX_PAYMENTS} payments in one disbursement and this batch has ${transfers.length}`,
    );
  }

  const contactColumn = opts.contact === 'EMAIL' ? 'email' : 'phone';
  const header = [contactColumn, 'id', 'amount', ...(opts.verification ? ['verification'] : []), 'paymentID'];
  const lines = [header.join(',')];
  const seen = new Set<string>();

  for (const { beneficiary: b, amount } of transfers) {
    const id = b.submissionId;
    // the platform trims both id columns, so an id with space at either end
    // would come back different and never match its payment
    if (EDGE_SPACE.test(id)) {
      throw new InstructionsError(
        `submission id ${JSON.stringify(id)} has whitespace at its start or end, which the platform would trim`,
      );
    }
    if (seen.has(id)) throw new InstructionsError(`submission ${id} appears twice`);
    seen.add(id);
    if (encoder.encode(id).length > MAX_ID_LENGTH) {
      throw new InstructionsError(`submission id ${id} is longer than ${MAX_ID_LENGTH} characters`);
    }

    try {
      if (parseAmount(amount) <= 0n) throw new RangeError('amount must be above zero');
    } catch (err) {
      throw new InstructionsError(`submission ${id}: ${(err as Error).message}`);
    }

    const contact = opts.contact === 'EMAIL' ? b.email : b.phone;
    if (!contact) throw new InstructionsError(`submission ${id} has no ${contactColumn}`);

    const cells = [contact, id, amount];
    if (opts.verification) {
      if (!b.verification) throw new InstructionsError(`submission ${id} has no verification value`);
      cells.push(b.verification);
    }
    cells.push(id);
    lines.push(cells.map(field).join(','));
  }

  return `${lines.join('\n')}\n`;
}
