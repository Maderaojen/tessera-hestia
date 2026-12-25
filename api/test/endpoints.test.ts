import { describe, expect, it, vi } from 'vitest';
import { ENDPOINTS, endpointPath, routePath, type EndpointName } from '../src/contract/endpoints.js';

vi.mock('../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  readScreen: vi.fn(async () => ''),
  screenSize: vi.fn(async () => null),
  submitText: vi.fn(async () => {}),
  sendKey: vi.fn(async () => {}),
  runCommandLine: vi.fn(async () => {}),
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab'],
}));

const { sessionsRouter } = await import('../src/routes/sessions.js');

type Layer = { route?: { path: string | string[]; methods: Record<string, boolean> } };
function routesOf(router: { stack: Layer[] }, mount: string): string[] {
  return router.stack.flatMap((layer) => {
    if (!layer.route) return [];
    const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
    const methods = Object.keys(layer.route.methods).filter((method) => layer.route!.methods[method]);
    return paths.flatMap((path) => methods.map((method) => `${method.toUpperCase()} ${path === '/' ? mount : `${mount}${path}`}`));
  });
}
const tableUnder = (prefix: string) => (Object.keys(ENDPOINTS) as EndpointName[])
  .filter((name) => name.startsWith(prefix))
  .map((name) => `${ENDPOINTS[name].method} ${ENDPOINTS[name].path}`);

describe('the endpoint table', () => {
  it('is what the sessions router serves, route for route', () => {
    expect(routesOf(sessionsRouter as unknown as { stack: Layer[] }, '/sessions').sort()).toEqual(tableUnder('sessions.').sort());
  });

  it('fills a path with its parameters, encoded', () => {
    expect(endpointPath('sessions.list')).toBe('/sessions');
    expect(endpointPath('sessions.conversation', { id: 's1', conversationId: 'c/2' })).toBe('/sessions/s1/conversations/c%2F2');
    expect(() => endpointPath('sessions.get', {} as { id: string })).toThrow(/no id/);
  });

  it('gives a router mounted under a path its own part of it', () => {
    expect(routePath('sessions.list', '/sessions')).toBe('/');
    expect(routePath('sessions.get', '/sessions')).toBe('/:id');
    expect(() => routePath('sessions.get', '/notes')).toThrow(/not under/);
  });
});
