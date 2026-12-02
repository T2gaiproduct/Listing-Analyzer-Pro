import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DropboxWriteRateLimitError,
  withDropboxWriteRetry,
} from "./dropbox-export-images.js";

test("withDropboxWriteRetry retries too_many_write_operations then succeeds", async () => {
  let attempts = 0;
  const result = await withDropboxWriteRetry("test-upload", async () => {
    attempts += 1;
    if (attempts < 3) {
      throw new DropboxWriteRateLimitError(1);
    }
    return "ok";
  });
  assert.equal(result, "ok");
  assert.equal(attempts, 3);
});

test("withDropboxWriteRetry surfaces non-rate-limit errors immediately", async () => {
  await assert.rejects(
    () =>
      withDropboxWriteRetry("test-upload", async () => {
        throw new Error("path/not_found");
      }),
    /path\/not_found/,
  );
});
