import express from 'express';
import { gunzipSync } from 'node:zlib';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compressJson } from '../../src/http/compress.js';
import { onLoopback } from '../loopback-server.js';

const big = { turns: Array.from({ length: 200 }, (_, i) => ({ i, text: '一段很長的回覆'.repeat(20) })) };
let base = '';
let close = () => {};

beforeAll(async () => {
  const app = express();
  app.use(compressJson);
  app.get('/big', (_req, res) => { res.json(big); });
  app.get('/small', (_req, res) => { res.json({ ok: true }); });
  const server = await onLoopback(app);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterAll(() => close());

function get(path: string, encoding?: string): Promise<{ headers: Record<string, unknown>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    request(`${base}${path}`, { headers: encoding ? { 'Accept-Encoding': encoding } : {} }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject).end();
  });
}

describe('compressJson', () => {
  it('gzips a large JSON answer for a client that takes it', async () => {
    const { headers, body } = await get('/big', 'gzip, deflate, br');
    expect(headers['content-encoding']).toBe('gzip');
    expect(body.length).toBeLessThan(JSON.stringify(big).length / 5);
    expect(JSON.parse(gunzipSync(body).toString('utf-8'))).toEqual(big);
  });

  it('leaves small answers and clients without gzip alone', async () => {
    expect((await get('/small', 'gzip')).headers['content-encoding']).toBeUndefined();
    const plain = await get('/big');
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(plain.body.toString('utf-8'))).toEqual(big);
  });
});
