// @vitest-environment node
/**
 * Caption tracks are requested by base language: metadata reports "es-US" while
 * YouTube lists its tracks as "es" or "es-orig", which an exact match never finds.
 */
import { describe, expect, it } from "vitest";

import { captionTrackPattern } from "@norish/api/video/caption-language";

describe("captionTrackPattern", () => {
  it("matches every track of a regional language", () => {
    expect(captionTrackPattern("es-US")).toBe("es.*");
  });

  it("matches a plain language tag", () => {
    expect(captionTrackPattern("en")).toBe("en.*");
  });
});
