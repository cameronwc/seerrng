import type { TlsStatusResponse } from '@server/interfaces/api/settingsInterfaces';

type BrowserTransportStatus = Pick<
  TlsStatusResponse,
  'mode' | 'httpAuthAllowed' | 'pendingRestart'
>;

/**
 * A browser can sign in only when the current request is HTTPS or the
 * direct-HTTP authentication is active. A saved transport choice is not
 * enough because listener and cookie changes require a restart.
 */
export const isBrowserTransportReady = (
  status: BrowserTransportStatus,
  browserUsesHttps: boolean
): boolean => {
  if (browserUsesHttps) {
    return true;
  }

  return (
    !status.pendingRestart &&
    status.mode === 'disabled' &&
    status.httpAuthAllowed
  );
};

/**
 * Whether to say "HTTPS is active through your reverse proxy". That note is
 * first-run guidance (it tells the administrator setup can go on without the
 * built-in HTTPS listener): it shows while setup is still required, and not
 * on the sign-in page of a finished installation, where it only stood between
 * every visitor and the sign-in form.
 */
export const showsProxyHttpsNotice = (
  status: Pick<TlsStatusResponse, 'mode' | 'httpAuthAllowed' | 'setupRequired'>,
  browserUsesHttps: boolean
): boolean =>
  status.mode === 'disabled' &&
  !status.httpAuthAllowed &&
  browserUsesHttps &&
  status.setupRequired;
