import { gzip } from 'node:zlib';
import type { NextFunction, Request, Response } from 'express';

// JSON answers go out gzipped to a client that takes it: a long session's
// turns are hundreds of KB of JSON and shrink to a fraction, which is most of
// the wait on a phone's network (2026-11-02: 卡皮扒拉's session 567 KB,
// the session list 1.26 MB, all uncompressed). Small answers aren't worth it.
// Streams (EventSource) and files don't go through res.json and are left as
// they are. The gzip runs off the event loop.
export const COMPRESS_MIN_BYTES = 1024;

export function compressJson(req: Request, res: Response, next: NextFunction): void {
  if (!/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    next();
    return;
  }
  const plain = res.json.bind(res);
  res.json = (value: unknown) => {
    const body = JSON.stringify(value);
    if (body === undefined || Buffer.byteLength(body) < COMPRESS_MIN_BYTES) return plain(value);
    gzip(body, { level: 5 }, (error, zipped) => {
      if (res.headersSent || res.writableEnded) return;
      if (error) {
        plain(value);
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.vary('Accept-Encoding');
      res.setHeader('Content-Length', zipped.length);
      res.end(zipped);
    });
    return res;
  };
  next();
}
