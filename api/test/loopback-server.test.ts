import { existsSync, readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { describe, expect, it } from 'vitest';
import { onLoopback } from './loopback-server.js';

const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'fixtures' ? [] : testFiles(full);
    return /\.ts$/.test(entry.name) ? [full] : [];
  });
}

describe('a test calling its own server', () => {
  it('listens on 127.0.0.1, the address it calls (onLoopback), never on every address', () => {
    // The public copy of the backend has no modules.
    const modules = path.join(api, 'modules');
    const roots = [path.join(api, 'test'), ...(existsSync(modules) ? readdirSync(modules) : []).map((name) => path.join(modules, name, 'test'))];
    const offenders = roots
      .flatMap((root) => { try { return testFiles(root); } catch { return []; } })
      .filter((file) => /\.listen\(0\)/.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(api, file));
    expect(offenders).toEqual([]);
  });

  it('answers on 127.0.0.1 as soon as it is handed over', async () => {
    const server = await onLoopback(express().get('/ping', (_req, res) => { res.send('pong'); }));
    try {
      const { address, port } = server.address() as { address: string; port: number };
      expect(address).toBe('127.0.0.1');
      const body = await new Promise<string>((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: '/ping' }, (res) => {
          let text = '';
          res.on('data', (chunk) => { text += chunk; });
          res.on('end', () => resolve(text));
        }).on('error', reject);
      });
      expect(body).toBe('pong');
    } finally {
      server.close();
    }
  });
});
