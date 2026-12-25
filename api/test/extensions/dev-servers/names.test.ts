import { describe, expect, it } from 'vitest';
import { madeName, urlsOf } from '../../../src/extensions/dev-servers/names.js';

describe('names and folders', () => {
  it('a runner is named by its tool, then the folder', () => {
    expect(madeName('node', 'node /x/node_modules/.bin/vite', '/work/app', [])).toBe('vite · app');
    expect(madeName('python3', 'python3 -m http.server 8000', '/srv/site', [])).toBe('http.server · site');
    expect(madeName('caddy', 'caddy run', null, [])).toBe('caddy');
    expect(madeName(null, null, null, [{ port: 3000, address: '*', exposure: 'all' }])).toBe(':3000');
  });
});

describe('addresses on the host', () => {
  it('localhost once for a port on both loopbacks, its own address when it listens on one only, none for a port that isn\'t HTTP', () => {
    expect(urlsOf([
      { port: 5173, address: '::1', exposure: 'loopback' },
      { port: 5173, address: '127.0.0.1', exposure: 'loopback' },
      { port: 8000, address: '192.168.1.5', exposure: 'address' },
      { port: 8443, address: 'fd00::1', exposure: 'address' },
      { port: 9000, address: '*', exposure: 'all' },
    ], ['http', 'http', 'http', 'https', null])).toEqual([
      { url: 'http://localhost:5173/', reach: 'host' },
      { url: 'http://192.168.1.5:8000/', reach: 'host' },
      { url: 'https://[fd00::1]:8443/', reach: 'host' },
    ]);
  });
});
