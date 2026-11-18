/**
 * The one connection to Claude, and what counts as an answer.
 *
 * Both describe boxes - a load sheet and a query - make the same kind of call:
 * a sentence in, a specification out, with somebody watching the button. So
 * they share a client, a ceiling on how long that person waits, and one place
 * that decides whether what came back is something to build from.
 */

import Anthropic from '@anthropic-ai/sdk';
import { env } from '../config/env.js';
import { ModelAnswerError } from './modelFailure.js';

/**
 * How long one attempt may take, in milliseconds.
 *
 * The SDK's own ceiling is ten minutes, and it retries twice - so a call that
 * was never going to answer held a request open for half an hour, long after
 * the browser had given up and reported "failed to fetch". Ninety seconds is
 * well past any specification this app asks for; one retry covers the
 * connection that drops or the service that is briefly busy.
 */
const ATTEMPT_TIMEOUT_MS = 90_000;
const RETRIES = 1;

let client: Anthropic | null = null;

/** The key comes from the environment and nowhere else. */
export function claude(): Anthropic {
  client ??= new Anthropic({ apiKey: env.anthropicApiKey, timeout: ATTEMPT_TIMEOUT_MS, maxRetries: RETRIES });
  return client;
}

/**
 * The parsed specification, or a reason there is not one.
 *
 * A response can come back complete in every outward sense and still have
 * nothing to read: cut off at the token ceiling part-way through the JSON, or
 * declined. Both used to surface as the same "could not be read", which sent
 * people to rephrase a request that had only been too long.
 */
export function specificationFrom<T>(
  response: { parsed_output: T | null; stop_reason: string | null },
  what: string,
): T {
  if (response.stop_reason === 'max_tokens') {
    throw new ModelAnswerError(
      `That ${what} came out longer than the app allows for in one answer. Ask for less in one go - fewer rows or fewer fields - and paste the rest in afterwards.`,
    );
  }
  if (response.stop_reason === 'refusal') {
    throw new ModelAnswerError(`Claude declined to answer that. Reword it as a plain request for a ${what}.`);
  }
  if (response.parsed_output === null) {
    throw new ModelAnswerError(`Claude answered, but not with a ${what} the app could read. Try once more.`);
  }
  return response.parsed_output;
}
