import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isBrowserTransportReady,
  showsProxyHttpsNotice,
} from './transportReadiness';

const status = (
  overrides: Partial<Parameters<typeof isBrowserTransportReady>[0]> = {}
) => ({
  mode: 'disabled' as const,
  httpAuthAllowed: false,
  pendingRestart: false,
  ...overrides,
});

describe('isBrowserTransportReady', () => {
  it('rejects direct HTTP when the explicit fallback is disabled', () => {
    assert.equal(isBrowserTransportReady(status(), false), false);
  });

  it('accepts direct HTTP only when the fallback is active', () => {
    assert.equal(
      isBrowserTransportReady(status({ httpAuthAllowed: true }), false),
      true
    );
  });

  it('accepts HTTPS supplied by a reverse proxy', () => {
    assert.equal(isBrowserTransportReady(status(), true), true);
  });

  it('requires HTTPS for built-in TLS modes', () => {
    assert.equal(
      isBrowserTransportReady(status({ mode: 'self-signed' }), false),
      false
    );
    assert.equal(
      isBrowserTransportReady(status({ mode: 'provided' }), true),
      true
    );
  });

  it('rejects direct HTTP while a saved choice awaits restart', () => {
    assert.equal(
      isBrowserTransportReady(
        status({ httpAuthAllowed: true, pendingRestart: true }),
        false
      ),
      false
    );
    assert.equal(
      isBrowserTransportReady(
        status({ mode: 'self-signed', pendingRestart: true }),
        true
      ),
      true
    );
  });
});

describe('showsProxyHttpsNotice', () => {
  const proxied = (
    overrides: Partial<Parameters<typeof showsProxyHttpsNotice>[0]> = {}
  ) => ({
    mode: 'disabled' as const,
    httpAuthAllowed: false,
    setupRequired: false,
    ...overrides,
  });

  it('tells a first-run administrator that the reverse proxy already provides HTTPS', () => {
    assert.equal(
      showsProxyHttpsNotice(proxied({ setupRequired: true }), true),
      true
    );
  });

  it('says nothing on the sign-in page of a finished installation', () => {
    // "you can continue setup" is no use to someone signing in
    assert.equal(showsProxyHttpsNotice(proxied(), true), false);
  });

  it('does not apply over plain HTTP, with direct HTTP sign-in, or with built-in TLS', () => {
    assert.equal(
      showsProxyHttpsNotice(proxied({ setupRequired: true }), false),
      false
    );
    assert.equal(
      showsProxyHttpsNotice(
        proxied({ setupRequired: true, httpAuthAllowed: true }),
        true
      ),
      false
    );
    assert.equal(
      showsProxyHttpsNotice(
        proxied({ setupRequired: true, mode: 'self-signed' }),
        true
      ),
      false
    );
  });
});
