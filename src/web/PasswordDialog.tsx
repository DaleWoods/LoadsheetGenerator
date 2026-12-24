/**
 * Changing your own password, from the bar.
 *
 * A dialog rather than a page of its own: it is done once in a while, from
 * wherever somebody happens to be, and the sheet they were half way through
 * building should still be underneath when it closes. The native element,
 * because it keeps the focus inside, closes on Escape and hands the focus back
 * to the link that opened it without any of that being written here.
 *
 * It is mounted when it is opened and unmounted when it closes, so nothing
 * typed into it is still in memory - or in the fields - the next time.
 */

import { useEffect, useRef, useState } from 'react';
import { MINIMUM_PASSWORD_LENGTH, passwordProblem } from '../shared/passwordRules.js';
import { changePassword } from './api.js';

interface Props {
  /** For the browser's password manager, which files the new password under it. */
  username: string;
  onClose: () => void;
}

export function PasswordDialog({ username, onClose }: Props): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeated, setRepeated] = useState('');
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [done, setDone] = useState(false);

  // Read by the listeners below, which are attached once.
  const busy = useRef(false);
  busy.current = working;
  const closed = useRef(onClose);
  closed.current = onClose;

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    // Escape, while the change is on its way, would close the dialog on an
    // answer nobody then sees - changed or not.
    const cancel = (event: Event): void => {
      if (busy.current) event.preventDefault();
    };
    const close = (): void => closed.current();
    element.addEventListener('cancel', cancel);
    element.addEventListener('close', close);
    if (!element.open) element.showModal();
    first.current?.focus();
    return () => {
      element.removeEventListener('cancel', cancel);
      element.removeEventListener('close', close);
    };
  }, []);

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (working) return;
    // Said here in the server's own words where it can be, so a slip costs no
    // round trip. The server checks all of it again whatever this decides.
    const problem = !current
      ? 'Enter your current password.'
      : (passwordProblem(next) ??
        (next !== repeated
          ? 'The two new passwords are not the same.'
          : next === current
            ? 'That is the password you already have. Choose a different one.'
            : null));
    if (problem) {
      setError(problem);
      return;
    }
    setWorking(true);
    setError(null);
    try {
      await changePassword(current, next);
      setDone(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setWorking(false);
    }
  }

  const type = shown ? 'text' : 'password';

  return (
    <dialog ref={dialog} className="dialog" aria-labelledby="password-dialog-title">
      {done ? (
        <div className="dialog-body">
          <h2 id="password-dialog-title">Password changed</h2>
          <p className="muted">
            You are still signed in here. Anywhere else this account was signed in has been signed out.
          </p>
          <div className="dialog-actions">
            <button type="button" autoFocus onClick={() => dialog.current?.close()}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form className="dialog-body" onSubmit={(event) => void submit(event)}>
          <h2 id="password-dialog-title">Change your password</h2>
          {/* Not shown: it is there so a password manager knows whose password this is. */}
          <input hidden type="text" name="username" autoComplete="username" value={username} readOnly />
          <label className="stacked">
            Current password
            <input
              ref={first}
              type={type}
              name="current-password"
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          </label>
          {/* The rule sits beside the label, not inside it: inside, it becomes part of the field's name. */}
          <div className="dialog-field">
            <label className="stacked">
              New password
              <input
                type={type}
                name="new-password"
                autoComplete="new-password"
                aria-describedby="password-dialog-rule"
                value={next}
                onChange={(e) => setNext(e.target.value)}
              />
            </label>
            <span id="password-dialog-rule" className="field-hint">
              At least {MINIMUM_PASSWORD_LENGTH} characters.
            </span>
          </div>
          <label className="stacked">
            New password again
            <input
              type={type}
              name="new-password-again"
              autoComplete="new-password"
              value={repeated}
              onChange={(e) => setRepeated(e.target.value)}
            />
          </label>
          <label className="dialog-check">
            <input type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} />
            Show what is typed
          </label>

          {error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="dialog-actions">
            <button type="button" className="secondary" disabled={working} onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button type="submit" disabled={working}>
              {working ? 'One moment…' : 'Change password'}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
