/**
 * The newest release tag of the Norish repository, read by the server.
 *
 * The browser cannot reach api.github.com under the homelab CSP, so the server
 * asks GitHub and the browser reads the answer over tRPC.
 */

import { serverLogger } from "@norish/shared-server/logger";

const GITHUB_TAGS_URL = "https://api.github.com/repos/norish-recipes/norish/tags";
const REQUEST_TIMEOUT_MS = 5_000;
const SUCCESS_TTL_MS = 60 * 60 * 1000;
const FAILURE_TTL_MS = 5 * 60 * 1000;

export interface LatestReleaseLookupOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface CachedVersion {
  version: string | null;
  expiresAt: number;
}

/**
 * Builds a lookup that remembers its last answer and shares one request across callers.
 * A success stays fresh for an hour and a failure only for five minutes.
 */
export function createLatestReleaseLookup(
  options: LatestReleaseLookupOptions = {}
): () => Promise<string | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  let cached: CachedVersion | null = null;
  let inFlight: Promise<string | null> | null = null;

  async function load(): Promise<string | null> {
    try {
      const response = await fetchImpl(GITHUB_TAGS_URL, {
        headers: {
          Accept: "application/vnd.github+json",
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        serverLogger.warn(
          { status: response.status, url: GITHUB_TAGS_URL },
          "Could not read the latest release tag"
        );
        cached = { version: null, expiresAt: now() + FAILURE_TTL_MS };

        return null;
      }

      const tags: unknown = await response.json();

      if (!Array.isArray(tags)) {
        serverLogger.warn({ url: GITHUB_TAGS_URL }, "The release tag list was not a list");
        cached = { version: null, expiresAt: now() + FAILURE_TTL_MS };

        return null;
      }

      const first = tags[0] as { name?: unknown } | undefined;
      const version = typeof first?.name === "string" ? first.name.replace(/^v/, "") : null;

      cached = { version, expiresAt: now() + SUCCESS_TTL_MS };

      return version;
    } catch (err) {
      serverLogger.warn({ err, url: GITHUB_TAGS_URL }, "Could not read the latest release tag");
      cached = { version: null, expiresAt: now() + FAILURE_TTL_MS };

      return null;
    }
  }

  return () => {
    if (cached && now() < cached.expiresAt) {
      return Promise.resolve(cached.version);
    }

    inFlight ??= load().finally(() => {
      inFlight = null;
    });

    return inFlight;
  };
}

export const getLatestReleaseVersion = createLatestReleaseLookup();
