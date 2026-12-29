// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createLatestReleaseLookup } from "@norish/shared-server/latest-release";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock("@norish/shared-server/logger", () => ({ serverLogger: { warn } }));

const GITHUB_TAGS_URL = "https://api.github.com/repos/norish-recipes/norish/tags";

function tagsResponse(tags: Array<{ name: string }>): Response {
  return new Response(JSON.stringify(tags), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("createLatestReleaseLookup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function setup() {
    let clock = 1_000;
    const fetchImpl = vi.fn<typeof fetch>();
    const lookup = createLatestReleaseLookup({
      fetchImpl,
      now: () => clock,
    });

    return {
      fetchImpl,
      lookup,
      advance(ms: number) {
        clock += ms;
      },
    };
  }

  it("treats a body that is not a list as a failure, logged and not cached as a success", async () => {
    const { fetchImpl, lookup } = setup();
    fetchImpl.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "rate limited" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );

    await expect(lookup()).resolves.toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("strips the leading v from the newest tag", async () => {
    const { fetchImpl, lookup } = setup();
    fetchImpl.mockResolvedValueOnce(tagsResponse([{ name: "v0.29.0" }]));

    await expect(lookup()).resolves.toBe("0.29.0");
    expect(fetchImpl).toHaveBeenCalledWith(
      GITHUB_TAGS_URL,
      expect.objectContaining({
        headers: { Accept: "application/vnd.github+json" },
        signal: expect.any(AbortSignal),
      })
    );
  });

  it("answers null when the tag list is empty", async () => {
    const { fetchImpl, lookup } = setup();
    fetchImpl.mockResolvedValueOnce(tagsResponse([]));

    await expect(lookup()).resolves.toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("answers null and logs when GitHub responds with an error", async () => {
    const { fetchImpl, lookup } = setup();
    fetchImpl.mockResolvedValueOnce(new Response("rate limited", { status: 403 }));

    await expect(lookup()).resolves.toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("answers null and logs when the request throws", async () => {
    const { fetchImpl, lookup } = setup();
    fetchImpl.mockRejectedValueOnce(new TypeError("fetch failed"));

    await expect(lookup()).resolves.toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("does not fetch again within 60 minutes of a success", async () => {
    const { fetchImpl, lookup, advance } = setup();
    fetchImpl.mockImplementation(async () => tagsResponse([{ name: "v0.29.0" }]));

    await expect(lookup()).resolves.toBe("0.29.0");

    advance(59 * 60 * 1000);
    await expect(lookup()).resolves.toBe("0.29.0");
    expect(fetchImpl).toHaveBeenCalledOnce();

    advance(60 * 1000);
    await expect(lookup()).resolves.toBe("0.29.0");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("does not fetch again within 5 minutes of a failure, but does after that", async () => {
    const { fetchImpl, lookup, advance } = setup();
    fetchImpl
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(tagsResponse([{ name: "v0.30.0" }]));

    await expect(lookup()).resolves.toBeNull();

    advance(4 * 60 * 1000);
    await expect(lookup()).resolves.toBeNull();
    expect(fetchImpl).toHaveBeenCalledOnce();

    advance(60 * 1000);
    await expect(lookup()).resolves.toBe("0.30.0");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("shares one in-flight request between concurrent callers", async () => {
    const { fetchImpl, lookup } = setup();
    let respond!: (response: Response) => void;
    fetchImpl.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        respond = resolve;
      })
    );

    const first = lookup();
    const second = lookup();
    const third = lookup();

    respond(tagsResponse([{ name: "v0.29.0" }]));

    await expect(Promise.all([first, second, third])).resolves.toEqual([
      "0.29.0",
      "0.29.0",
      "0.29.0",
    ]);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
