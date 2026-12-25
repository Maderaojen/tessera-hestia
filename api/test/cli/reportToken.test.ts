import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { reportTokenCommand, type ReportTokenDeps } from '../../src/cli/reportToken.js';

let cwd: string;
let logs: string[];
let calls: { route: string; method: string; body?: unknown }[];
beforeEach(async () => { cwd = await mkdtemp(path.join(os.tmpdir(), 'report-token-')); logs = []; calls = []; });
afterEach(() => rm(cwd, { recursive: true, force: true }));

const TOKEN = 'hestia-report.id-1.the-secret';
const reportToken = { id: 'id-1', name: 'n/one', host: 'quasar', folder: '/w', createdAt: 0, expiresAt: Date.UTC(2099, 5, 1) };
const deps = (): ReportTokenDeps => ({
  api: async <T>(route: string, init?: { method?: string; body?: unknown }) => {
    calls.push({ route, method: init?.method ?? 'GET', body: init?.body });
    return (init?.method === 'POST' ? { reportToken, token: TOKEN } : { reportTokens: [reportToken, { ...reportToken, id: 'id-2', expiresAt: 1 }] }) as T;
  },
  fail: (message) => { throw new Error(message); },
  log: (line) => logs.push(line),
  cwd, commandName: 'hestia-dev',
});
const CREATE = ['create', '--name', 'n/one', '--host', 'quasar', '--out', 'token'];

it('creates one into an owner-only file and never prints it', async () => {
  await reportTokenCommand(CREATE, deps());
  expect(calls).toEqual([{ route: '/report-tokens', method: 'POST', body: { name: 'n/one', host: 'quasar', folder: cwd, days: 180 } }]);
  expect(await readFile(path.join(cwd, 'token'), 'utf8')).toBe(`${TOKEN}\n`);
  expect((await stat(path.join(cwd, 'token'))).mode & 0o777).toBe(0o600);
  expect(logs.join('\n')).not.toContain('the-secret');
  expect(logs.join('\n')).toContain('2099-06-01');
});

it('asks for none when the file is there already, and takes it back when it can\'t be written', async () => {
  await writeFile(path.join(cwd, 'token'), 'mine');
  await expect(reportTokenCommand(CREATE, deps())).rejects.toThrow('token');
  expect(calls).toEqual([]);
  expect(await readFile(path.join(cwd, 'token'), 'utf8')).toBe('mine');
  await expect(reportTokenCommand([...CREATE.slice(0, -1), 'no/such/folder'], deps())).rejects.toThrow('ENOENT');
  expect(calls.at(-1)).toMatchObject({ route: '/report-tokens/id-1', method: 'DELETE' });
});

it('lists and takes back', async () => {
  await reportTokenCommand(['list'], deps());
  expect(logs).toHaveLength(2);
  await reportTokenCommand(['revoke', 'id-1'], deps());
  expect(calls.at(-1)).toMatchObject({ route: '/report-tokens/id-1', method: 'DELETE' });
});

it.each([[[]], [['create']], [[...CREATE, '--days', 'x']], [[...CREATE, '--name', 'again']], [['revoke']], [['list', 'x']]])('shows how it is used: %j', async (args) => {
  await expect(reportTokenCommand(args, deps())).rejects.toThrow('usage: hestia-dev report-token create');
  expect(calls).toEqual([]);
});
