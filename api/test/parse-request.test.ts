import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { parseRequest } from '../src/http/parse.js';

function answer() {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  return { res: { status } as unknown as Response, status, json };
}

describe('parseRequest', () => {
  const schema = z.object({ name: z.string().min(1) });

  it('hands back what the schema read and answers nothing', () => {
    const { res, status } = answer();
    expect(parseRequest(res, schema, { name: 'a', extra: 1 })).toEqual({ name: 'a' });
    expect(status).not.toHaveBeenCalled();
  });

  it('answers 400 invalid_request with the schema\'s words, or the ones given', () => {
    const own = answer();
    expect(parseRequest(own.res, schema, {})).toBeNull();
    expect(own.status).toHaveBeenCalledWith(400);
    expect(own.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid_request', message: schema.safeParse({}).error!.message }));

    const given = answer();
    expect(parseRequest(given.res, schema, undefined, 'name is required')).toBeNull();
    expect(given.json).toHaveBeenCalledWith({ code: 'invalid_request', message: 'name is required', error: 'name is required' });
  });
});
