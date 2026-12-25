// What the dev servers' calls refuse with: the HTTP status and code router.ts answers.

export type DevServerErrorCode = 'not_found' | 'invalid_request' | 'unsupported' | 'dev_server_not_running' | 'dev_server_not_web' | 'tailnet_unavailable' | 'tailnet_share_failed';

export class DevServerError extends Error {
  constructor(readonly status: number, readonly code: DevServerErrorCode, message: string, readonly params?: Record<string, string>) {
    super(message);
  }
}
