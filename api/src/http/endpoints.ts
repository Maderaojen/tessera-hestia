import type { RequestHandler, Router } from 'express';
import { ENDPOINTS, routePath, type EndpointName, type EndpointParams } from '../contract/endpoints.js';

// A router's routes from the contract's endpoint table (contract/endpoints.ts):
// the method and the path come from there, so the API and its clients
// can't spell one differently.

const METHODS = { GET: 'get', POST: 'post', PUT: 'put', PATCH: 'patch', DELETE: 'delete' } as const;

/** Registers on `router`, mounted at `mount`, a handler per endpoint `on(name, ...handlers)`. */
export function endpointsOn(router: Router, mount: string) {
  return <N extends EndpointName>(name: N, ...handlers: RequestHandler<EndpointParams<N>>[]): void => {
    router[METHODS[ENDPOINTS[name].method]](routePath(name, mount), ...(handlers as RequestHandler[]));
  };
}
