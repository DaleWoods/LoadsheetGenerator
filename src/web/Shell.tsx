/**
 * Who is signed in, and what they see.
 *
 * The app is behind a login (§4), so nothing is rendered until the session is
 * known: showing the generator and then snatching it away would be worse than a
 * moment's blank page. A user still holding a password somebody else chose gets
 * the change form and nothing else.
 */

import { useEffect, useRef, useState } from 'react';
import { App } from './App.js';
import { AccountsPanel } from './AccountsPanel.js';
import { AuditPanel } from './AuditPanel.js';
import { HistoryPanel } from './HistoryPanel.js';
import { QueriesPanel } from './QueriesPanel.js';
import { RepositoryPanel } from './RepositoryPanel.js';
import { LoginPage } from './LoginPage.js';
import { PasswordDialog } from './PasswordDialog.js';
import {
  SESSION_ENDED,
  fetchItemTypes,
  fetchSession,
  queryModes,
  signOut,
  type ItemType,
  type SessionUser,
  type SheetRequest,
} from './api.js';

type View = 'generator' | 'queries' | 'repository' | 'history' | 'accounts' | 'audit';

export function Shell(): JSX.Element {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [known, setKnown] = useState(false);
  const [view, setView] = useState<View>('generator');
  /** A request picked out of the history, on its way back into the picker. */
  const [reuse, setReuse] = useState<{ request: SheetRequest; nonce: number } | null>(null);
  /** Counted, so opening the same sheet twice is still two openings. */
  const openInBuilder = (request: SheetRequest): void => {
    setReuse((current) => ({ request, nonce: (current?.nonce ?? 0) + 1 }));
    setView('generator');
  };
  const [itemTypes, setItemTypes] = useState<ItemType[]>([]);
  const [queriesEnabled, setQueriesEnabled] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const nav = useRef<HTMLElement>(null);

  // On a phone the tabs are wider than the screen and scroll sideways, and a
  // tab cut off at the edge read as a broken bar rather than as "there is more
  // this way". The edge with more beyond it fades. Written straight onto the
  // element rather than kept in state, so scrolling does not re-render the app.
  useEffect(() => {
    const element = nav.current;
    if (!element) return;
    const update = (): void => {
      const beyond = element.scrollWidth - element.clientWidth - element.scrollLeft;
      element.toggleAttribute('data-more-left', element.scrollLeft > 1);
      element.toggleAttribute('data-more-right', beyond > 1);
    };
    update();
    element.addEventListener('scroll', update, { passive: true });
    // The tabs change width when the web font arrives, not only on resize.
    const observer = new ResizeObserver(update);
    observer.observe(element);
    for (const tab of Array.from(element.children)) observer.observe(tab);
    return () => {
      element.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, [user, known]);

  // A tab chosen from off the edge, or switched to by opening a sheet from the
  // history, is brought fully into the bar.
  useEffect(() => {
    nav.current?.querySelector<HTMLElement>('.current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [view]);

  useEffect(() => {
    if (!user || user.mustChange) return;
    fetchItemTypes().then(setItemTypes).catch(() => undefined);
    queryModes()
      .then((modes) => setQueriesEnabled(modes.describe))
      .catch(() => undefined);
  }, [user]);

  useEffect(() => {
    fetchSession()
      .then(setUser)
      .catch(() => setUser(null))
      .finally(() => setKnown(true));
  }, []);

  // The dialog is only ever closed by itself. A session that ends underneath
  // it takes the whole page away without that happening, and it would be
  // standing open again, unasked, when its owner next signed in.
  useEffect(() => {
    if (!user || user.mustChange) setChangingPassword(false);
  }, [user]);

  // The session ran out, or was ended, while the app was open. Asked again
  // rather than assumed: the answer may be "signed in, but choose a password".
  useEffect(() => {
    const ended = (): void => {
      fetchSession()
        .then(setUser)
        .catch(() => setUser(null));
    };
    window.addEventListener(SESSION_ENDED, ended);
    return () => window.removeEventListener(SESSION_ENDED, ended);
  }, []);

  if (!known) return <div className="page" />;
  if (!user || user.mustChange) return <LoginPage user={user} onSignedIn={setUser} />;

  return (
    <>
      <div className="topbar">
        <span className="brand">
          <span className="brand-mark" aria-hidden="true">
            LS
          </span>
          <span className="brand-name">Load Sheets</span>
        </span>
        <nav ref={nav}>
          <button
            type="button"
            className={view === 'generator' ? 'tab current' : 'tab'}
            onClick={() => setView('generator')}
          >
            Build one
          </button>
          <button
            type="button"
            className={view === 'queries' ? 'tab current' : 'tab'}
            onClick={() => setView('queries')}
          >
            Write a query
          </button>
          <button
            type="button"
            className={view === 'repository' ? 'tab current' : 'tab'}
            onClick={() => setView('repository')}
          >
            Repository
          </button>
          <button
            type="button"
            className={view === 'history' ? 'tab current' : 'tab'}
            onClick={() => setView('history')}
          >
            History
          </button>
          {user.role === 'admin' ? (
            <>
              <button
                type="button"
                className={view === 'accounts' ? 'tab current' : 'tab'}
                onClick={() => setView('accounts')}
              >
                Accounts
              </button>
              <button
                type="button"
                className={view === 'audit' ? 'tab current' : 'tab'}
                onClick={() => setView('audit')}
              >
                Audit
              </button>
            </>
          ) : null}
        </nav>
        <span className="who">
          <span className="who-name" title={user.displayName}>
            {user.displayName}
          </span>
          <button type="button" className="link" onClick={() => setChangingPassword(true)}>
            change password
          </button>
          <button
            type="button"
            className="link"
            onClick={() => {
              void signOut().then(() => setUser(null));
            }}
          >
            sign out
          </button>
        </span>
      </div>
      {changingPassword ? (
        <PasswordDialog username={user.username} onClose={() => setChangingPassword(false)} />
      ) : null}
      {/*
        * Kept mounted and hidden rather than rendered only when it is the tab
        * in front. Unmounting it threw away a sheet that was half built - the
        * fields, the pasted rows, the description - every time somebody went
        * to look something up in the repository and came back.
        */}
      <div hidden={view !== 'generator'}>
        <App reuse={reuse} />
      </div>
      {view === 'queries' ? (
        <div className="page">
          <QueriesPanel enabled={queriesEnabled} />
        </div>
      ) : null}
      {view === 'repository' ? (
        <div className="page">
          <RepositoryPanel
            itemTypes={itemTypes}
            isAdmin={user.role === 'admin'}
            onOpen={openInBuilder}
          />
        </div>
      ) : null}
      {view === 'history' ? (
        <div className="page">
          <HistoryPanel onReuse={openInBuilder} />
        </div>
      ) : null}
      {view === 'accounts' ? (
        <div className="page">
          <AccountsPanel />
        </div>
      ) : null}
      {view === 'audit' ? (
        <div className="page">
          <AuditPanel />
        </div>
      ) : null}
    </>
  );
}
