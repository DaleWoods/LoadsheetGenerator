/**
 * What a password has to be, said once.
 *
 * The server decides: `setPassword` refuses anything this refuses, whatever
 * the browser sent. It lives here, rather than beside the hashing, so the form
 * that changes a password can say the rule before somebody types against it and
 * can say the same sentence the server would - a hint written by hand in the
 * page is a second copy that goes wrong the day the first one changes.
 */

export const MINIMUM_PASSWORD_LENGTH = 10;

export function passwordProblem(password: string): string | null {
  if (password.length < MINIMUM_PASSWORD_LENGTH) {
    return `A password needs at least ${MINIMUM_PASSWORD_LENGTH} characters.`;
  }
  if (password.trim().length === 0) return 'A password cannot be only spaces.';
  return null;
}
