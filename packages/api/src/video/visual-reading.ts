import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

import { generateStructured } from "@norish/shared-server/ai/runtime/runtime";
import { videoLogger } from "@norish/shared-server/logger";
import { getFfmpegPath } from "@norish/shared-server/media/ffmpeg";

const execFileAsync = promisify(execFile);

/** One contact sheet is a 4 by 3 grid of frames. */
export const FRAMES_PER_SHEET = 12;
const SHEET_COLUMNS = 4;

/** Frames per video at most; a longer video gets a longer interval to stay within it. */
export const MAX_VISUAL_FRAMES = 48;
export const MIN_VISUAL_INTERVAL = 3;
export const MAX_VISUAL_INTERVAL = 30;
const FFMPEG_TIMEOUT_MS = 120_000;

/** What the vision model returns for the frames: only what it can see. */
export const visualReadingSchema = z.object({
  ingredients: z.array(z.string()),
  steps: z.array(z.string()),
});

export interface VisualSheetPlan {
  /** Seconds between two sampled frames. */
  interval: number;
  /** Frames sampled from the whole video. */
  frames: number;
  /** Contact sheets those frames fill. */
  sheets: number;
}

/**
 * The seconds between frames from VIDEO_VISUAL_INTERVAL_SECONDS. Zero, unset,
 * or out of range turns the reading off; an out-of-range value is logged.
 */
export function configuredVisualInterval(raw: string | undefined): number {
  const trimmed = raw?.trim() ?? "";

  if (trimmed === "" || trimmed === "0") return 0;

  const value = Number(trimmed);

  if (!Number.isInteger(value) || value < MIN_VISUAL_INTERVAL || value > MAX_VISUAL_INTERVAL) {
    videoLogger.warn({ value: trimmed }, "VIDEO_VISUAL_INTERVAL_SECONDS out of range, reading off");

    return 0;
  }

  return value;
}

/** How a video of this length is sampled, or null when the reading is off. */
export function visualSheetPlan(
  durationSeconds: number,
  configured: number
): VisualSheetPlan | null {
  if (configured <= 0 || !(durationSeconds > 0)) return null;

  const interval = Math.max(configured, Math.ceil(durationSeconds / MAX_VISUAL_FRAMES));
  const frames = Math.ceil(durationSeconds / interval);

  return { interval, frames, sheets: Math.ceil(frames / FRAMES_PER_SHEET) };
}

/** The ffmpeg arguments that write one contact sheet covering `count` frames from `start`. */
export function sheetArguments(
  videoPath: string,
  start: number,
  count: number,
  interval: number,
  output: string
): string[] {
  const columns = Math.min(SHEET_COLUMNS, count);
  const rows = Math.ceil(count / columns);

  return [
    "-v",
    "error",
    "-y",
    "-ss",
    String(start),
    "-t",
    String(count * interval),
    "-i",
    videoPath,
    "-vf",
    `fps=1/${interval},scale=360:-2,tile=${columns}x${rows}`,
    "-frames:v",
    "1",
    "-q:v",
    "4",
    output,
  ];
}

/** The model's lists as the text the extraction reads, or null when both are empty. */
export function formatVisualReading(reading: z.infer<typeof visualReadingSchema>): string | null {
  const ingredients = reading.ingredients.map((item) => item.trim()).filter(Boolean);
  const steps = reading.steps.map((item) => item.trim()).filter(Boolean);

  if (ingredients.length === 0 && steps.length === 0) return null;

  const lines = [
    "INGREDIENTS VISIBLE IN THE FRAMES:",
    ...ingredients.map((item) => `- ${item}`),
    "",
    "STEPS VISIBLE IN THE FRAMES:",
    ...steps.map((item, index) => `${index + 1}. ${item}`),
  ];

  return lines.join("\n");
}

/**
 * Read the ingredients and steps visible on screen, from contact sheets of
 * the video's frames. Null when the reading is off or fails: the transcript
 * and caption are still there, so a failed reading never fails the import.
 */
export async function readVisualContent(
  videoPath: string,
  durationSeconds: number,
  title: string,
  rawInterval: string | undefined
): Promise<string | null> {
  const plan = visualSheetPlan(durationSeconds, configuredVisualInterval(rawInterval));

  if (!plan) return null;

  const ffmpeg = getFfmpegPath();

  if (!ffmpeg) {
    videoLogger.warn({ title }, "ffmpeg not found, visual reading skipped");

    return null;
  }

  const dir = await mkdtemp(join(tmpdir(), "norish-visual-"));

  try {
    const images: { data: string; mimeType: string }[] = [];

    for (let sheet = 0; sheet < plan.sheets; sheet += 1) {
      const count = Math.min(FRAMES_PER_SHEET, plan.frames - sheet * FRAMES_PER_SHEET);
      const output = join(dir, `sheet-${sheet}.jpg`);
      const start = sheet * FRAMES_PER_SHEET * plan.interval;

      await execFileAsync(ffmpeg, sheetArguments(videoPath, start, count, plan.interval, output), {
        timeout: FFMPEG_TIMEOUT_MS,
      });
      images.push({ data: (await readFile(output)).toString("base64"), mimeType: "image/jpeg" });
    }

    const reading = await generateStructured({
      prompt: "video-visual-reading",
      schema: visualReadingSchema,
      sections: [
        `VIDEO: ${title}`,
        `CONTACT SHEETS: ${plan.sheets}, ${FRAMES_PER_SHEET} frames each, one frame every ${plan.interval} seconds, in order.`,
      ],
      images,
    });

    return formatVisualReading(reading);
  } catch (error) {
    videoLogger.warn(
      { title, error: error instanceof Error ? error.message : String(error) },
      "Visual reading failed, extracting from the transcript and caption alone"
    );

    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
