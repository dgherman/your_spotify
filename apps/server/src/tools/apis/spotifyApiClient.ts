import Axios, {
	AxiosError,
	AxiosHeaders,
	AxiosInstance,
	CreateAxiosDefaults,
	InternalAxiosRequestConfig,
} from "axios";
import { wait } from "../misc";
import { logger } from "../logger";
import { getWithDefault } from "../env";
import { isRetryableServerError, transientRetryBackoffMs } from "./retryPolicy";

type RetryAfterRequestConfig = InternalAxiosRequestConfig & {
	_retryAfterHandled?: boolean;
	_serverErrorRetries?: number;
};

/**
 * Axios client for the Spotify API that, across all instances:
 *   - paces requests with a proactive minimum spacing (SPOTIFY_API_DELAY_MS)
 *     so bulk work (startup enrichment, imports) does not trigger an
 *     aggressive rate-limit ban in the first place;
 *   - honours short Retry-After headers reactively (shared global gate +
 *     one in-band retry).
 *
 * Long Retry-After windows (a real multi-hour ban) are deliberately NOT
 * absorbed here: waiting them out in the request interceptor would freeze
 * every caller — including OAuth and the startup migration — for hours.
 * Instead the 429 is re-thrown with its headers intact so the existing
 * fork layers handle it at the right granularity:
 *   - getters (getTrack/getAlbum/getArtist) swallow it and return undefined
 *     (data stays missing, retried on the next fixMissingTrackData pass);
 *   - the looper converts it to SpotifyRateLimitError and pauses the cycle;
 *   - the importers wait the full Retry-After and retry the item.
 */
export class RetryAfterAwareAxiosClient {
	/** Max time a single request will ever block in this interceptor. */
	static readonly MAX_RETRY_AFTER_WAIT_MS = 60_000;

	/** In-band retries for transient gateway errors (502/503/504). */
	static readonly MAX_SERVER_ERROR_RETRIES = 3;

	/** Default proactive spacing if SPOTIFY_API_DELAY_MS is unset. */
	static readonly DEFAULT_SPACING_MS = 2_000;

	/** Shared reactive backoff window (only ever holds short Retry-Afters). */
	private static sharedRetryAfterUntil = 0;

	/** Shared proactive spacing slot reservation across all instances. */
	private static nextRequestSlot = 0;

	readonly instance: AxiosInstance;

	constructor(config: CreateAxiosDefaults = {}) {
		this.instance = Axios.create(config);
		this.attachInterceptors();
	}

	private static parseRetryAfter(headerValue: string | null) {
		if (!headerValue) {
			return undefined;
		}

		const seconds = Number(headerValue);
		if (Number.isFinite(seconds)) {
			return Math.max(0, seconds * 1000);
		}

		const retryAt = Date.parse(headerValue);
		if (Number.isNaN(retryAt)) {
			return undefined;
		}

		return Math.max(0, retryAt - Date.now());
	}

	private static getRetryAfterDelay(
		headers: AxiosHeaders | Record<string, unknown> | undefined,
	) {
		if (!headers) {
			return undefined;
		}

		const retryAfterHeader =
			headers instanceof AxiosHeaders
				? headers.get("retry-after")
				: headers["retry-after"];

		if (Array.isArray(retryAfterHeader)) {
			return RetryAfterAwareAxiosClient.parseRetryAfter(
				retryAfterHeader[0] ?? null,
			);
		}

		return RetryAfterAwareAxiosClient.parseRetryAfter(
			typeof retryAfterHeader === "string" ? retryAfterHeader : null,
		);
	}

	/**
	 * Record a Retry-After only if it is short enough to ride out in-band.
	 * Long bans are intentionally not stored so they cannot gate (freeze)
	 * every subsequent request; callers handle those.
	 */
	private static registerRetryAfter(delay: number | undefined) {
		if (!delay || delay <= 0) {
			return undefined;
		}

		if (delay <= RetryAfterAwareAxiosClient.MAX_RETRY_AFTER_WAIT_MS) {
			const retryAfterUntil = Date.now() + delay + 1000;
			RetryAfterAwareAxiosClient.sharedRetryAfterUntil = Math.max(
				RetryAfterAwareAxiosClient.sharedRetryAfterUntil,
				retryAfterUntil,
			);
		}
		return delay;
	}

	/**
	 * Reserve the next proactive spacing slot and wait for it plus any short
	 * shared backoff. Both contributions are bounded, so this never blocks
	 * for more than spacing + MAX_RETRY_AFTER_WAIT_MS.
	 */
	private static async waitForTurn() {
		const now = Date.now();
		const spacing = getWithDefault(
			"SPOTIFY_API_DELAY_MS",
			RetryAfterAwareAxiosClient.DEFAULT_SPACING_MS,
		);

		const slot = Math.max(now, RetryAfterAwareAxiosClient.nextRequestSlot);
		RetryAfterAwareAxiosClient.nextRequestSlot = slot + spacing;

		const until = Math.max(slot, RetryAfterAwareAxiosClient.sharedRetryAfterUntil);
		const delay = until - now;
		if (delay > 0) {
			logger.debug(`Spacing/backoff Spotify request for ${delay}ms`);
			await wait(delay);
		}
	}

	private attachInterceptors() {
		this.instance.interceptors.request.use(async config => {
			await RetryAfterAwareAxiosClient.waitForTurn();
			return config;
		});

		this.instance.interceptors.response.use(
			response => {
				RetryAfterAwareAxiosClient.registerRetryAfter(
					RetryAfterAwareAxiosClient.getRetryAfterDelay(response.headers),
				);
				return response;
			},
			async (error: AxiosError) => {
				const retryAfterDelay = RetryAfterAwareAxiosClient.registerRetryAfter(
					RetryAfterAwareAxiosClient.getRetryAfterDelay(
						error.response?.headers,
					),
				);
				const config = error.config as RetryAfterRequestConfig | undefined;

				// Only ride out SHORT 429s in-band. Long bans are re-thrown so the
				// caller layers (getters / looper / importers) handle them.
				if (
					error.response?.status === 429 &&
					retryAfterDelay &&
					retryAfterDelay <= RetryAfterAwareAxiosClient.MAX_RETRY_AFTER_WAIT_MS &&
					config &&
					!config._retryAfterHandled
				) {
					config._retryAfterHandled = true;
					await RetryAfterAwareAxiosClient.waitForTurn();
					return this.instance.request(config);
				}

				// Transient gateway errors (502/503/504) are upstream blips, not
				// rate limits. Ride them out in-band with bounded exponential
				// backoff so a single hiccup mid-import does not abort the run.
				if (isRetryableServerError(error.response?.status) && config) {
					const attempt = config._serverErrorRetries ?? 0;
					if (
						attempt < RetryAfterAwareAxiosClient.MAX_SERVER_ERROR_RETRIES
					) {
						config._serverErrorRetries = attempt + 1;
						const backoff = transientRetryBackoffMs(attempt);
						logger.warn(
							`Spotify request failed with ${error.response?.status}, retrying ${attempt + 1}/${RetryAfterAwareAxiosClient.MAX_SERVER_ERROR_RETRIES} in ${backoff}ms`,
						);
						await wait(backoff);
						await RetryAfterAwareAxiosClient.waitForTurn();
						return this.instance.request(config);
					}
				}

				throw error;
			},
		);
	}
}
