import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { idempotency } from '../src/http/idempotency.js';

// A request sent again on another way, done once (contract/idempotency.ts;
// docs/plans/host-routes.md): the same key from the same login gets the
// first answer back.

// `hold`: /messages answers only once that many requests have reached the
// middleware (it takes them in synchronously), so a repeat surely arrives
// while the first still runs.
function app(options: Parameters<typeof idempotency>[0] = {}, hold = 0) {
  let done = 0;
  let arrived = 0;
  let allArrived!: () => void;
  const everyoneIn = new Promise<void>((resolve) => { allArrived = resolve; });
  const server = express();
  server.use(express.json());
  server.use((_req, _res, next) => {
    arrived += 1;
    if (arrived >= hold) allArrived();
    next();
  });
  server.use(idempotency(options));
  server.post('/messages', async (_req, res) => {
    done += 1;
    await everyoneIn;
    res.status(201).json({ id: `m${done}` });
  });
  server.delete('/things/:id', (_req, res) => {
    done += 1;
    res.status(204).end();
  });
  let failNext = 0;
  server.post('/flaky', (_req, res) => {
    done += 1;
    if (failNext > 0) { failNext -= 1; res.status(502).json({ code: 'upstream' }); return; }
    res.status(201).json({ id: `f${done}` });
  });
  server.post('/file', (_req, res) => {
    done += 1;
    res.type('text/plain').send(`file ${done}`);
  });
  server.get('/things', (_req, res) => {
    done += 1;
    res.json({ done });
  });
  return { server, done: () => done, failOnce: () => { failNext = 1; } };
}

const KEY = 'key-0123456789';

describe('Idempotency-Key', () => {
  it('a repeat gets the first answer, without doing it again', async () => {
    const { server, done } = app();
    const first = await request(server).post('/messages').set('Idempotency-Key', KEY).send({ text: 'hi' });
    const again = await request(server).post('/messages').set('Idempotency-Key', KEY).send({ text: 'hi' });
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.body).toEqual(first.body);
    expect(again.headers['idempotency-replayed']).toBe('true');
    expect(done()).toBe(1);
  });

  it('a repeat sent while the first still runs waits for it', async () => {
    const { server, done } = app({}, 2);
    const [a, b] = await Promise.all([
      request(server).post('/messages').set('Idempotency-Key', KEY).send({}),
      request(server).post('/messages').set('Idempotency-Key', KEY).send({}),
    ]);
    expect(a.body).toEqual(b.body);
    expect(done()).toBe(1);
  });

  it('an empty answer is given again too', async () => {
    const { server, done } = app();
    await request(server).delete('/things/1').set('Idempotency-Key', KEY);
    const again = await request(server).delete('/things/1').set('Idempotency-Key', KEY);
    expect(again.status).toBe(204);
    expect(done()).toBe(1);
  });

  it('another key, no key, or a GET: done each time', async () => {
    const { server, done } = app();
    await request(server).post('/messages').set('Idempotency-Key', KEY).send({});
    await request(server).post('/messages').set('Idempotency-Key', 'key-other-12345').send({});
    await request(server).post('/messages').send({});
    await request(server).get('/things').set('Idempotency-Key', KEY);
    expect(done()).toBe(4);
  });

  it('the same key for another request is refused', async () => {
    const { server } = app();
    await request(server).post('/messages').set('Idempotency-Key', KEY).send({});
    const other = await request(server).delete('/things/1').set('Idempotency-Key', KEY);
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('idempotency_key_reused');
  });

  it('a malformed key is refused', async () => {
    const { server } = app();
    expect((await request(server).post('/messages').set('Idempotency-Key', 'no').send({})).status).toBe(400);
  });

  it('forgotten after its window, and at most maxKeys are kept', async () => {
    let now = 0;
    const { server, done } = app({ now: () => now, windowMs: 1000, maxKeys: 2 });
    await request(server).post('/messages').set('Idempotency-Key', KEY).send({});
    now = 1001;
    await request(server).post('/messages').set('Idempotency-Key', KEY).send({});
    expect(done()).toBe(2);
    await request(server).post('/messages').set('Idempotency-Key', 'key-b-1234567').send({});
    await request(server).post('/messages').set('Idempotency-Key', 'key-c-1234567').send({});
    await request(server).post('/messages').set('Idempotency-Key', KEY).send({});
    expect(done()).toBe(5);
  });

  it('a failure on the host is not kept: the repeat is done again', async () => {
    const { server, done, failOnce } = app();
    failOnce();
    const first = await request(server).post('/flaky').set('Idempotency-Key', KEY).send({});
    const again = await request(server).post('/flaky').set('Idempotency-Key', KEY).send({});
    expect(first.status).toBe(502);
    expect(again.status).toBe(201);
    expect(again.headers['idempotency-replayed']).toBeUndefined();
    expect(done()).toBe(2);
  });

  it('an answer that is not JSON is not replayed as empty: the repeat is done again', async () => {
    const { server, done } = app();
    await request(server).post('/file').set('Idempotency-Key', KEY);
    const again = await request(server).post('/file').set('Idempotency-Key', KEY);
    expect(again.text).toBe('file 2');
    expect(done()).toBe(2);
  });

  it('a repeat waiting on a first request that never answers is let through, not left hanging', async () => {
    let calls = 0;
    let firstIn!: () => void;
    const firstArrived = new Promise<void>((resolve) => { firstIn = resolve; });
    const server = express();
    server.use(idempotency({ waitMs: 50 }));
    server.post('/stuck', (_req, res) => {
      calls += 1;
      if (calls === 1) { firstIn(); return; } // never answers
      res.status(201).json({ ok: true });
    });
    void request(server).post('/stuck').set('Idempotency-Key', KEY).timeout(400).catch(() => undefined);
    await firstArrived;
    const again = await request(server).post('/stuck').set('Idempotency-Key', KEY).timeout(400);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('idempotency_key_in_progress');
  });
});
