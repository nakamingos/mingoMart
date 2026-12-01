const BASE_DELAY = 1000;
const MAX_DELAY = 8000;

/**
 * How long to wait before retrying an image: about 1s, 2s, 4s, then 8s. The delay varies by up to
 * 25% either way, so images that failed together aren't all requested again at the same moment.
 *
 * @param attempt - Which retry this is, starting at 1
 */
export function imageRetryDelay(attempt: number): number {
  const delay = Math.min(BASE_DELAY * 2 ** (attempt - 1), MAX_DELAY);
  return delay * (0.75 + Math.random() * 0.5);
}

/** An image request that got an error response, or no response (status 0). */
export class ImageFetchError extends Error {
  constructor(sha: string, readonly status: number) {
    super(`Failed to fetch image ${sha}: ${status}`);
    this.name = 'ImageFetchError';
  }

  /** Storage is overloaded or failing, or the connection failed, so the image may well exist. */
  get isTemporary(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}
