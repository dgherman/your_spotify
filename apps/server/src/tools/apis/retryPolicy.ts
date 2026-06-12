/**
 * Classification of Spotify HTTP error statuses for the fork's resilience
 * layers. Kept dependency-free so it is unit-testable in isolation.
 */

const RETRYABLE_GATEWAY_STATUSES = new Set([502, 503, 504]);

const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 8000;

/**
 * Transient upstream/gateway failures (Bad Gateway / Service Unavailable /
 * Gateway Timeout). These are not the caller's fault and typically clear on a
 * short retry, so they are worth riding out in-band rather than aborting bulk
 * work (imports, startup enrichment).
 */
export function isRetryableServerError(status: number | undefined): boolean {
	return status !== undefined && RETRYABLE_GATEWAY_STATUSES.has(status);
}

/**
 * Any 5xx. Used as the getter backstop: if in-band retries are exhausted, a
 * server error must not be allowed to throw out of a getter and abort an
 * import — it is swallowed (data stays missing, retried next pass) exactly
 * like a 403/429.
 */
export function isServerError(status: number | undefined): boolean {
	return status !== undefined && status >= 500 && status < 600;
}

/**
 * Exponential backoff (ms) for a 0-based retry attempt, capped so a single
 * request never blocks unboundedly.
 */
export function transientRetryBackoffMs(attempt: number): number {
	if (attempt < 0) {
		return 0;
	}
	return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt);
}
