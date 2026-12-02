import { createReadStream, statSync } from 'node:fs';
import { parse } from 'csv-parse';
import type { Submission } from '@harambee-aid/core';
import { SourceError, parseSubmissionTime, type SubmissionSource } from './source.js';

export interface CsvSourceOptions {
  path: string;
  idColumn?: string;
  delimiter?: string;
}

const TIME_COLUMN = '_submission_time';

export class CsvSource implements SubmissionSource {
  private readonly path: string;
  private readonly idColumn: string;
  private readonly delimiter: string;

  constructor(opts: CsvSourceOptions) {
    this.path = opts.path;
    this.idColumn = opts.idColumn ?? '_id';
    this.delimiter = opts.delimiter ?? ',';
  }

  async *read(): AsyncIterable<Submission> {
    let fallbackTime: Date;
    try {
      fallbackTime = statSync(this.path).mtime;
    } catch (err) {
      throw new SourceError(`cannot read csv at ${this.path}: ${(err as Error).message}`);
    }

    const parser = createReadStream(this.path).pipe(
      parse({
        columns: true,
        bom: true,
        trim: true,
        skip_empty_lines: true,
        delimiter: this.delimiter,
      }),
    );

    const seen = new Set<string>();
    let row = 0;
    for await (const record of parser as AsyncIterable<Record<string, string>>) {
      row += 1;
      if (row === 1 && !(this.idColumn in record)) {
        throw new SourceError(`csv has no "${this.idColumn}" column`);
      }

      const id = record[this.idColumn];
      if (!id) throw new SourceError(`row ${row} has an empty "${this.idColumn}"`);
      if (seen.has(id)) throw new SourceError(`row ${row} repeats submission id ${id}`);
      seen.add(id);

      const submittedAt = parseSubmissionTime(record[TIME_COLUMN], fallbackTime);
      yield { id, submittedAt, fields: record };
    }
  }
}
