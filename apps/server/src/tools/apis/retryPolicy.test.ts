import { test } from "node:test";
import assert from "node:assert/strict";
import {
	isRetryableServerError,
	isServerError,
	transientRetryBackoffMs,
} from "./retryPolicy.ts";

test("isRetryableServerError: true for transient gateway statuses", () => {
	for (const status of [502, 503, 504]) {
		assert.equal(isRetryableServerError(status), true, `status ${status}`);
	}
});

test("isRetryableServerError: false for non-transient / non-5xx statuses", () => {
	for (const status of [200, 404, 403, 429, 500, 501, undefined]) {
		assert.equal(
			isRetryableServerError(status),
			false,
			`status ${status} should not be retried in-band`,
		);
	}
});

test("isServerError: true for any 5xx", () => {
	for (const status of [500, 502, 503, 504, 599]) {
		assert.equal(isServerError(status), true, `status ${status}`);
	}
});

test("isServerError: false for non-5xx and undefined", () => {
	for (const status of [200, 404, 403, 429, 400, 600, undefined]) {
		assert.equal(isServerError(status), false, `status ${status}`);
	}
});

test("transientRetryBackoffMs: exponential growth from attempt 0", () => {
	assert.equal(transientRetryBackoffMs(0), 1000);
	assert.equal(transientRetryBackoffMs(1), 2000);
	assert.equal(transientRetryBackoffMs(2), 4000);
});

test("transientRetryBackoffMs: capped at 8000ms", () => {
	assert.equal(transientRetryBackoffMs(3), 8000);
	assert.equal(transientRetryBackoffMs(10), 8000);
});

test("transientRetryBackoffMs: non-negative for invalid attempt", () => {
	assert.equal(transientRetryBackoffMs(-1), 0);
});
