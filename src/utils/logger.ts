/**
 * Minimal structured logger.
 *
 * Every line is a single JSON object so logs stay machine-readable and easy
 * to grep. Callers must never pass message contents, tokens or raw payloads;
 * only identifiers (socket id, IP), event names and error metadata.
 */

type LogLevel = 'info' | 'warn' | 'error';

type LogFields = Record<string, unknown>;

function errorFields(value: unknown): unknown {
  if (value instanceof Error) {
    const withCode = value as Error & { code?: unknown; errno?: unknown };
    return {
      name: value.name,
      message: value.message,
      ...(withCode.code !== undefined ? { code: withCode.code } : {}),
      ...(withCode.errno !== undefined ? { errno: withCode.errno } : {}),
    };
  }
  return value;
}

function write(level: LogLevel, event: string, fields: LogFields = {}): void {
  const record: LogFields = {
    ts: new Date().toISOString(),
    level,
    event,
  };

  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    record[key] = errorFields(value);
  }

  let line: string;
  try {
    line = JSON.stringify(record);
  } catch {
    line = JSON.stringify({
      ts: record.ts,
      level,
      event,
      fields: 'unserializable',
    });
  }

  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  info(event: string, fields?: LogFields): void {
    write('info', event, fields);
  },
  warn(event: string, fields?: LogFields): void {
    write('warn', event, fields);
  },
  error(event: string, fields?: LogFields): void {
    write('error', event, fields);
  },
};
