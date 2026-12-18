/**
 * The session lock-down (docs/ARCHITECTURE.md section 15; project rule 4: the app never
 * talks to the network). Enforced, not just intended:
 *
 *  - Chromium's spellchecker downloads dictionaries from a Google server as soon as the
 *    session exists. MEASURED in the toolchain spike: neither webPreferences.spellcheck=false
 *    nor setSpellCheckerEnabled(false) stops that request; an empty language list does;
 *  - every request whose scheme is not on the allow-list is cancelled and logged (scheme and
 *    host only). The list is `app:`, `ptk:`, `blob:`, `data:`, plus `devtools:` under the
 *    test switch. `file:`, `chrome:` and `about:` are not on it; adding a scheme needs a test
 *    that shows why;
 *  - every permission request and permission check is denied.
 */
import type { Session } from 'electron';
import { APP_SCHEME, LOCAL_SCHEME } from '../shared/identity';
import type { Logger } from './log';

/** The request schemes the page may use. */
export function allowedSchemes(testMode: boolean): ReadonlySet<string> {
  const allowed = new Set([`${APP_SCHEME}:`, `${LOCAL_SCHEME}:`, 'blob:', 'data:']);
  if (testMode) allowed.add('devtools:');
  return allowed;
}

/** What is logged for a blocked request: its scheme and host, never its path or query. */
export function describeBlockedUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host !== '' ? `${parsed.protocol}//${parsed.host}` : parsed.protocol;
  } catch {
    return '(unreadable address)';
  }
}

export function lockDownSession(ses: Session, options: { readonly testMode: boolean; readonly log: Logger }): void {
  const { log } = options;
  ses.setSpellCheckerLanguages([]);
  ses.setSpellCheckerEnabled(false);

  const allowed = allowedSchemes(options.testMode);
  ses.webRequest.onBeforeRequest((details, callback) => {
    let scheme = '';
    try {
      scheme = new URL(details.url).protocol;
    } catch {
      // unreadable address: blocked
    }
    if (allowed.has(scheme)) {
      callback({});
    } else {
      log.warn(`blocked request to ${describeBlockedUrl(details.url)}`);
      callback({ cancel: true });
    }
  });

  ses.setPermissionRequestHandler((_contents, permission, callback) => {
    log.warn(`denied permission request: ${permission}`);
    callback(false);
  });
  ses.setPermissionCheckHandler(() => false);
}
