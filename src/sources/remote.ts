import { SourceError } from './source.js';

export function secureSourceOrigin(server: string, name: string): string {
  const url = new URL(server);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' &&
    (url.hostname === 'localhost' || url.hostname.endsWith('.localhost') ||
      url.hostname === '127.0.0.1' || url.hostname === '[::1]'))) {
    throw new SourceError(`${name} requires HTTPS except on localhost`);
  }
  return url.origin;
}

export function flattenFields(record: Record<string, unknown>): Record<string, unknown> {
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
