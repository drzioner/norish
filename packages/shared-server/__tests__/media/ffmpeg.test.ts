import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getFfmpegPath } from "@norish/shared-server/media/ffmpeg";

// The image has neither a shell nor `which`, so PATH holds nothing but what each test puts there.
describe.skipIf(process.platform === "win32")("getFfmpegPath on PATH", () => {
  let root: string;

  function place(directory: string, mode: number): string {
    const target = path.join(root, directory, "ffmpeg");

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "", { mode });

    return target;
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "ffmpeg-path-"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("finds ffmpeg without running a shell", () => {
    const expected = place("bin", 0o755);

    vi.stubEnv(
      "PATH",
      ["", path.join(root, "missing"), path.join(root, "bin")].join(path.delimiter)
    );

    expect(getFfmpegPath()).toBe(expected);
  });

  it("passes over a file that cannot be run and a directory of the same name", () => {
    place("plain", 0o644);
    fs.mkdirSync(path.join(root, "folder", "ffmpeg"), { recursive: true });

    const expected = place("bin", 0o755);

    vi.stubEnv(
      "PATH",
      ["plain", "folder", "bin"].map((dir) => path.join(root, dir)).join(path.delimiter)
    );

    expect(getFfmpegPath()).toBe(expected);
  });
});
