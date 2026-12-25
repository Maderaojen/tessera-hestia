import { describe, expect, it } from 'vitest';
import { approvalLink, approvalSetupLink, parseApprovalLink, parseApprovalSetupLink, parseConnectLink } from '../src/contract/index.js';

// The QR code a device asking for approval shows.
const BACKEND = 'https://quasar.tail1.ts.net:8443';
const ID = 'AbCdEfGhIjKlMnOpQrStUv';

describe('approval links', () => {
  it('round-trips, in either app’s scheme, and carries no secret', () => {
    const link = approvalLink(BACKEND, ID, 'hestia-dev');
    expect(link).toBe(`hestia-dev://approve?url=${encodeURIComponent(BACKEND)}&r=${ID}`);
    expect(parseApprovalLink(link)).toEqual({ backendUrl: BACKEND, requestId: ID });
    expect(parseApprovalLink(approvalLink(BACKEND, ID))).toEqual({ backendUrl: BACKEND, requestId: ID });
    expect(link).not.toContain('#');
  });

  it('refuses anything else', () => {
    expect(parseApprovalLink(`https://example.com/approve?url=${BACKEND}&r=${ID}`)).toBeNull();
    expect(parseApprovalLink(`hestia://pair?url=${BACKEND}&r=${ID}`)).toBeNull();
    expect(parseApprovalLink(`hestia://approve?url=${BACKEND}&r=short`)).toBeNull();
    expect(parseApprovalLink(`hestia://approve?r=${ID}`)).toBeNull();
    expect(parseApprovalLink(`hestia://approve?url=${BACKEND}&r=${ID}&x=${'a'.repeat(2100)}`)).toBeNull();
    expect(parseApprovalLink('not a link')).toBeNull();
  });

  it('is not a connect link', () => {
    expect(parseConnectLink(approvalLink(BACKEND, ID))).toBeNull();
  });
});

describe('approval setup links', () => {
  it('round-trips, carries only the address, and is never a request’s link', () => {
    expect(parseApprovalSetupLink(approvalSetupLink(BACKEND, 'hestia-dev'))).toEqual({ backendUrl: BACKEND });
    expect(parseApprovalSetupLink(approvalLink(BACKEND, ID))).toBeNull();
    expect(parseApprovalLink(approvalSetupLink(BACKEND))).toBeNull();
    expect(parseApprovalSetupLink(`https://x/approve?url=${BACKEND}`)).toBeNull();
    expect(parseApprovalSetupLink('hestia://approve')).toBeNull();
  });
});
