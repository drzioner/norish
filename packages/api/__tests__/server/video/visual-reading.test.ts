import { describe, expect, it } from "vitest";

import {
  configuredVisualInterval,
  formatVisualReading,
  FRAMES_PER_SHEET,
  MAX_VISUAL_FRAMES,
  sheetArguments,
  visualSheetPlan,
} from "@norish/api/video/visual-reading";

describe("configuredVisualInterval", () => {
  it("turns the reading off when unset, empty or zero", () => {
    expect(configuredVisualInterval(undefined)).toBe(0);
    expect(configuredVisualInterval("")).toBe(0);
    expect(configuredVisualInterval("0")).toBe(0);
  });

  it("reads a whole number of seconds within range", () => {
    expect(configuredVisualInterval("7")).toBe(7);
    expect(configuredVisualInterval(" 10 ")).toBe(10);
  });

  it("turns the reading off for values out of range or not whole", () => {
    expect(configuredVisualInterval("1")).toBe(0);
    expect(configuredVisualInterval("31")).toBe(0);
    expect(configuredVisualInterval("7.5")).toBe(0);
    expect(configuredVisualInterval("seven")).toBe(0);
  });
});

describe("visualSheetPlan", () => {
  it("is null when the reading is off or the duration is unknown", () => {
    expect(visualSheetPlan(274, 0)).toBeNull();
    expect(visualSheetPlan(0, 7)).toBeNull();
  });

  it("samples at the configured interval for a short video", () => {
    // 274 s at 7 s is 40 frames, which fill 4 sheets of 12.
    expect(visualSheetPlan(274, 7)).toEqual({ interval: 7, frames: 40, sheets: 4 });
  });

  it("stretches the interval so a long video stays within the frame budget", () => {
    const plan = visualSheetPlan(3600, 7);

    expect(plan).not.toBeNull();
    expect(plan!.frames).toBeLessThanOrEqual(MAX_VISUAL_FRAMES);
    expect(plan!.interval).toBe(Math.ceil(3600 / MAX_VISUAL_FRAMES));
    expect(plan!.sheets).toBe(Math.ceil(plan!.frames / FRAMES_PER_SHEET));
  });
});

describe("sheetArguments", () => {
  it("builds a 4 by 3 sheet for a full group of frames", () => {
    const args = sheetArguments("/tmp/v.mp4", 84, 12, 7, "/tmp/s0.jpg");

    expect(args).toContain("-ss");
    expect(args[args.indexOf("-ss") + 1]).toBe("84");
    expect(args[args.indexOf("-t") + 1]).toBe("84");
    expect(args[args.indexOf("-vf") + 1]).toBe("fps=1/7,scale=360:-2,tile=4x3");
    expect(args[args.length - 1]).toBe("/tmp/s0.jpg");
  });

  it("shrinks the grid for a last sheet with fewer frames", () => {
    const args = sheetArguments("/tmp/v.mp4", 252, 4, 7, "/tmp/s3.jpg");

    expect(args[args.indexOf("-vf") + 1]).toBe("fps=1/7,scale=360:-2,tile=4x1");
    expect(args[args.indexOf("-t") + 1]).toBe("28");
  });
});

describe("formatVisualReading", () => {
  it("is null when the model found nothing", () => {
    expect(formatVisualReading({ ingredients: [], steps: [] })).toBeNull();
    expect(formatVisualReading({ ingredients: ["  "], steps: [] })).toBeNull();
  });

  it("lists the ingredients and numbers the steps", () => {
    const text = formatVisualReading({
      ingredients: ["Papas", " Cebolla "],
      steps: ["Hervir las papas", "Picar la cebolla"],
    });

    expect(text).toBe(
      [
        "INGREDIENTS VISIBLE IN THE FRAMES:",
        "- Papas",
        "- Cebolla",
        "",
        "STEPS VISIBLE IN THE FRAMES:",
        "1. Hervir las papas",
        "2. Picar la cebolla",
      ].join("\n")
    );
  });
});
