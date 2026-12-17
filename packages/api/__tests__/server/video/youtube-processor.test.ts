// @vitest-environment node
/**
 * When the YouTube processor falls back from captions to transcription (#645):
 * only when the captions held no usable recipe, never when the AI provider
 * itself refused, which a transcription would only ask again. A video that
 * shows several dishes yields one recipe for each, each with the video.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FullRecipeInsertDTO } from "@norish/shared/contracts/dto/recipe";
import { cleanupFile } from "@norish/api/video/cleanup";
import { YouTubeProcessor } from "@norish/api/video/processors/youtube";
import { AIProviderError, AIResponseError } from "@norish/shared-server/ai/runtime/errors";
import { convertToMp4, saveVideoFile } from "@norish/shared-server/media/storage";

const boundary = vi.hoisted(() => ({
  getVideoMetadata: vi.fn(),
  downloadVideoAudio: vi.fn(),
  transcribe: vi.fn(),
  extractDishRecipesFromVideo: vi.fn(),
}));

vi.mock("@norish/api/video/yt-dlp", () => ({
  getVideoMetadata: boundary.getVideoMetadata,
  validateVideoLength: vi.fn(),
  downloadVideo: vi.fn().mockResolvedValue({ filePath: "/tmp/v.mp4", extension: ".mp4" }),
  downloadVideoAudio: boundary.downloadVideoAudio,
  downloadCaptions: vi.fn().mockResolvedValue({ found: false }),
  parseVttFile: vi.fn(),
  getFfmpegPath: () => null,
}));

vi.mock("@norish/shared-server/media/storage", () => ({
  convertToMp4: vi.fn().mockResolvedValue({ filePath: "/tmp/v.mp4", converted: false }),
  saveVideoFile: vi.fn().mockResolvedValue({ video: "recipes/recipe-1/v.mp4", duration: 47 }),
  deleteRecipeImagesDir: vi.fn(),
}));

vi.mock("@norish/shared-server/ai/runtime/runtime", () => ({ transcribe: boundary.transcribe }));
vi.mock("@norish/api/video/normalizer", () => ({
  extractDishRecipesFromVideo: boundary.extractDishRecipesFromVideo,
}));
vi.mock("@norish/api/video/cleanup", () => ({ cleanupFile: vi.fn() }));
vi.mock("@norish/shared-server/logger", () => ({
  videoLogger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

/** The one dish a video with a single recipe yields, under the import's own recipe ID. */
function oneDish(recipe: FullRecipeInsertDTO) {
  return [{ recipeId: "recipe-1", recipe }];
}

function process() {
  return new YouTubeProcessor().process({
    url: "https://www.youtube.com/watch?v=abc",
    recipeId: "recipe-1",
    householdCategories: [],
  });
}

beforeEach(() => {
  boundary.getVideoMetadata.mockResolvedValue({
    title: "Pasta",
    description: "A quick pasta with garlic, chilli and good olive oil. ".repeat(6),
    duration: 47,
    thumbnail: "",
    videoStream: "present",
  });
  boundary.downloadVideoAudio.mockResolvedValue("/tmp/a.mp3");
  boundary.transcribe.mockResolvedValue("first, boil the water");
});

describe("a caption extraction that fails", () => {
  it("fails the import without transcribing when the AI provider refused", async () => {
    const rateLimited = new AIProviderError("The AI provider rate-limited the request.", {
      retryable: true,
    });

    boundary.extractDishRecipesFromVideo.mockRejectedValue(rateLimited);

    await expect(process()).rejects.toBe(rateLimited);
    expect(boundary.transcribe).not.toHaveBeenCalled();
  });

  it("falls back to transcription when the captions held no usable recipe", async () => {
    boundary.extractDishRecipesFromVideo
      .mockRejectedValueOnce(new AIResponseError("missing required fields"))
      .mockResolvedValueOnce(oneDish({ name: "Pasta" } as FullRecipeInsertDTO));

    await expect(process()).resolves.toMatchObject([{ recipe: { name: "Pasta" } }]);
    expect(boundary.transcribe).toHaveBeenCalledWith("/tmp/a.mp3");
  });
});

describe("a caption recipe without steps", () => {
  const stepless = () => oneDish({ name: "Caption pasta", steps: [] } as FullRecipeInsertDTO);

  it("transcribes the video for its method", async () => {
    boundary.extractDishRecipesFromVideo.mockResolvedValueOnce(stepless()).mockResolvedValueOnce(
      oneDish({
        name: "Pasta",
        steps: [{ step: "Boil the pasta.", systemUsed: "metric", order: 1 }],
      } as FullRecipeInsertDTO)
    );

    await expect(process()).resolves.toMatchObject([{ recipe: { name: "Pasta" } }]);
    expect(boundary.transcribe).toHaveBeenCalledWith("/tmp/a.mp3");
  });

  it("keeps the caption recipe when transcription fails", async () => {
    boundary.extractDishRecipesFromVideo.mockResolvedValueOnce(stepless());
    boundary.transcribe.mockRejectedValue(new Error("Transcription provider unreachable"));

    await expect(process()).resolves.toMatchObject([{ recipe: { name: "Caption pasta" } }]);
  });
});

describe("a video that shows several dishes", () => {
  it("returns every dish, each saved with its own copy of the video", async () => {
    const withSteps = (name: string) =>
      ({
        name,
        steps: [{ step: `Cook the ${name}.`, systemUsed: "metric", order: 1 }],
      }) as unknown as FullRecipeInsertDTO;

    boundary.extractDishRecipesFromVideo.mockResolvedValueOnce([
      { recipeId: "recipe-1", recipe: withSteps("Rice") },
      { recipeId: "recipe-2", recipe: withSteps("Salad") },
    ]);

    const dishes = await process();

    expect(dishes.map((dish) => [dish.recipeId, dish.recipe.name])).toEqual([
      ["recipe-1", "Rice"],
      ["recipe-2", "Salad"],
    ]);
    expect(dishes.every((dish) => dish.recipe.videos?.length === 1)).toBe(true);
    expect(saveVideoFile).toHaveBeenCalledWith("/tmp/v.mp4", "recipe-1", 47);
    expect(saveVideoFile).toHaveBeenCalledWith("/tmp/v.mp4", "recipe-2", 47);
    expect(boundary.transcribe).not.toHaveBeenCalled();
  });

  it("removes the downloaded video only after every dish has its copy", async () => {
    const temporaryVideo = "/app/uploads/video-temp/video-1.mp4";
    const events: string[] = [];
    const dish = (recipeId: string, name: string) => ({
      recipeId,
      recipe: {
        name,
        steps: [{ step: `Cook the ${name}.`, systemUsed: "metric", order: 1 }],
      } as unknown as FullRecipeInsertDTO,
    });

    vi.mocked(convertToMp4).mockResolvedValueOnce({
      filePath: temporaryVideo,
      converted: false,
      method: "original",
    });
    vi.mocked(saveVideoFile)
      .mockImplementationOnce(async (_path, recipeId) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        events.push(`saved ${recipeId}`);

        return { video: `recipes/${recipeId}/v.mp4`, duration: 47 };
      })
      .mockImplementationOnce(async (_path, recipeId) => {
        events.push(`saved ${recipeId}`);

        return { video: `recipes/${recipeId}/v.mp4`, duration: 47 };
      });
    vi.mocked(cleanupFile).mockImplementationOnce(async (filePath) => {
      events.push(`removed ${filePath}`);
    });
    boundary.extractDishRecipesFromVideo.mockResolvedValueOnce([
      dish("recipe-1", "Rice"),
      dish("recipe-2", "Salad"),
    ]);

    await process();
    expect(events).toEqual(["saved recipe-1", "saved recipe-2", `removed ${temporaryVideo}`]);
  });
});
