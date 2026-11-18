/**
 * What to tell somebody when the model call behind "work it out" fails.
 *
 * These are the failures that only happen on a deployment - a key that has
 * been rotated, a rate limit, the service being busy - and each one wants a
 * different next move from the person waiting. "Something went wrong" sends
 * them to try again whether or not trying again can work.
 */

import Anthropic from '@anthropic-ai/sdk';

/** The model answered, but not with something the app can build from. */
export class ModelAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelAnswerError';
  }
}

export interface ModelFailure {
  status: number;
  /** For the screen. */
  message: string;
  /** For the server log. */
  log: string;
}

export function describeModelFailure(error: unknown): ModelFailure | null {
  if (error instanceof ModelAnswerError) {
    return { status: 502, message: error.message, log: error.message };
  }
  // Most specific first: the timeout is a connection error, and both are API errors.
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return {
      status: 504,
      message: 'Claude took too long to answer and was given up on. Try again, or ask for less in one go.',
      log: 'timed out',
    };
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return {
      status: 502,
      message: 'The app could not reach Claude. Try again in a moment.',
      log: `connection error: ${error.message}`,
    };
  }
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return {
      status: 502,
      message:
        'Claude refused the API key the server is using. ANTHROPIC_API_KEY needs checking on the server; picking fields by hand still works.',
      log: `${error.status}: ${error.message}`,
    };
  }
  if (error instanceof Anthropic.RateLimitError) {
    return {
      status: 503,
      message: 'Claude is being asked too much at once. Give it a minute and try again.',
      log: `429: ${error.message}`,
    };
  }
  if (error instanceof Anthropic.APIError) {
    const busy = typeof error.status === 'number' && error.status >= 500;
    return {
      status: 502,
      message: busy
        ? 'Claude is having trouble at the moment. Try again shortly.'
        : 'Claude could not take that request. It has been logged; picking fields by hand still works.',
      log: `${error.status ?? 'no status'}: ${error.message}`,
    };
  }
  return null;
}
