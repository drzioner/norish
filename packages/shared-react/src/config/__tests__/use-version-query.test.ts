import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTestQueryClient, createTestWrapper } from "@norish/shared-react/platform/testing";

import { useVersionQuery } from "..";
import { answerRead, resetTRPCFake } from "../../trpc/testing";

vi.mock("../../trpc", async () => (await import("../../trpc/testing")).mockTRPC());

describe("the version query", () => {
  beforeEach(resetTRPCFake);

  it("reports an update when the latest release is newer than the current version", async () => {
    const { result } = renderHook(() => useVersionQuery("0.28.0"), {
      wrapper: createTestWrapper(createTestQueryClient()),
    });

    await waitFor(() => answerRead("config.latestVersion", { version: "0.29.0" }));
    await waitFor(() => expect(result.current.latestVersion).toBe("0.29.0"));
    expect(result.current.updateAvailable).toBe(true);
  });

  it("reports no update when the server could not read a version", async () => {
    const { result } = renderHook(() => useVersionQuery("0.28.0"), {
      wrapper: createTestWrapper(createTestQueryClient()),
    });

    await waitFor(() => answerRead("config.latestVersion", { version: null }));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.latestVersion).toBeNull();
    expect(result.current.updateAvailable).toBe(false);
  });
});
