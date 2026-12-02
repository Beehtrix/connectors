import type { Submission } from '@harambee-aid/core';

export interface SubmissionSource {
  read(): AsyncIterable<Submission>;
}

export class SourceError extends Error {
  override name = 'SourceError';
}

// kobo stamps submissions in utc but leaves off the zone suffix
export function parseSubmissionTime(value: unknown, fallback: Date): Date {
  if (typeof value !== 'string' || value === '') return fallback;
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value);
  const parsed = new Date(hasZone ? value : `${value}Z`);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}
