import type { Response } from 'express';
import type { z } from 'zod';
import { sendError } from './errors.js';

/**
 * What a request's query or body holds, checked by `schema`; null once a
 * value it doesn't take was answered with 400 invalid_request. `message`
 * replaces the schema's own words where those say nothing useful. Only for
 * a schema that never yields nothing (no optional or nullable one): null
 * means answered.
 */
export function parseRequest<T extends z.ZodType<object | string>>(res: Response, schema: T, value: unknown, message?: string): z.output<T> | null {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  sendError(res, 400, 'invalid_request', message ?? parsed.error.message);
  return null;
}
