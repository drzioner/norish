import { randomUUID } from "node:crypto";

import type { VideoDishFocus } from "@norish/api/parser/extraction-prompts";
import type { FullRecipeInsertDTO } from "@norish/shared/contracts/dto/recipe";
import {
  getExtractionLogContext,
  normalizeExtractionOutput,
  validateExtractionOutput,
} from "@norish/api/parser/extraction-normalizer";
import { buildVideoExtractionSections } from "@norish/api/parser/extraction-prompts";
import { recipeExtractionSchema } from "@norish/api/parser/extraction.schema";
import { EXTRACTION_FAITHFULNESS_LEVELS } from "@norish/api/parser/recipe-extraction";
import { asDecisionState, shadowScore } from "@norish/shared-server/ai/enrichment/verification";
import { AIResponseError } from "@norish/shared-server/ai/runtime/errors";
import { generateStructured } from "@norish/shared-server/ai/runtime/runtime";
import { videoLogger } from "@norish/shared-server/logger";
import { deleteRecipeImagesDir, downloadImage } from "@norish/shared-server/media/storage";

import type { VideoDishRecipe, VideoMetadata } from "./types";
import { withoutPlaceholderSteps } from "./cooking-steps";
import { listVideoDishes } from "./dishes";
import { readVisualContent } from "./visual-reading";

/**
 * Read the frames of a downloaded video, when the visual reading is on.
 * Read once per video, whatever the number of dishes it yields.
 */
async function readVideoFrames(
  videoPath: string | null | undefined,
  metadata: VideoMetadata
): Promise<string | null> {
  if (!videoPath) return null;

  return readVisualContent(
    videoPath,
    metadata.duration,
    metadata.title,
    process.env.VIDEO_VISUAL_INTERVAL_SECONDS
  );
}

/**
 * Extract one recipe from a video's text: the whole video, or the one dish it is asked for.
 */
async function extractOneRecipe(
  transcript: string,
  metadata: VideoMetadata,
  recipeId: string,
  url: string,
  householdCategories: readonly string[],
  visualContent: string | null,
  dish: VideoDishFocus | null
): Promise<FullRecipeInsertDTO> {
  const jsonLd = await generateStructured({
    prompt: "recipe-extraction",
    schema: recipeExtractionSchema,
    sections: buildVideoExtractionSections(transcript, {
      url,
      title: metadata.title,
      description: metadata.description,
      duration: metadata.duration,
      uploader: metadata.uploader,
      visualContent,
      categories: householdCategories,
      dish,
    }),
  });

  // A video that holds no recipe is a domain outcome the schema cannot state.
  const validation = validateExtractionOutput(jsonLd);

  if (!validation.valid) {
    videoLogger.error({ url, ...validation.details }, validation.error);

    throw new AIResponseError(validation.error!);
  }

  videoLogger.debug(
    { url, ...getExtractionLogContext(jsonLd, null) },
    "AI video response received"
  );

  // Enrichment Validation in shadow, as for a page: the extraction is scored
  // against the text it was read from — the transcript, the caption, or
  // both — and the verdict logged; nothing acts on it yet.
  await shadowScore({
    feature: "recipe-extraction",
    state: { source: transcript, extracted: asDecisionState(jsonLd) },
    instructions: "How faithful is this extracted recipe to the source text?",
    criteria: EXTRACTION_FAITHFULNESS_LEVELS,
  });

  // Download thumbnail as recipe image if available. Each recipe of a video
  // has its own ID, so each stores its own copy of the thumbnail.
  let thumbnailPath: string | undefined;

  if (metadata.thumbnail) {
    try {
      thumbnailPath = await downloadImage(metadata.thumbnail, recipeId);
    } catch (_error) {
      // Continue without image rather than failing
      videoLogger.debug({ url }, "Failed to download video thumbnail");
    }
  }

  // Normalize using shared normalizer
  const normalized = await normalizeExtractionOutput(jsonLd, {
    url,
    image: thumbnailPath,
    recipeId,
    householdCategories,
  });

  if (!normalized) {
    videoLogger.error({ url }, "Failed to normalize recipe from JSON-LD");

    throw new AIResponseError("Failed to normalize the extracted recipe data.");
  }

  videoLogger.info(
    { url, ...getExtractionLogContext(jsonLd, normalized) },
    "Video recipe extraction completed"
  );

  return normalized;
}

/**
 * Extract recipe from video transcript using AI.
 *
 * Runs under the recipe-extraction prompt with transcript sections appended.
 *
 * @param transcript - The video transcript text.
 * @param metadata - Video metadata (title, description, duration, etc.).
 * @param url - Source URL of the video.
 * @param householdCategories - The household's category names.
 * @param videoPath - The downloaded video file. When given and the visual reading is
 *   on (VIDEO_VISUAL_INTERVAL_SECONDS), the frames are read too.
 * @returns The extracted recipe; throws on AI failure or when the video holds no recipe.
 */
export async function extractRecipeFromVideo(
  transcript: string,
  metadata: VideoMetadata,
  recipeId: string,
  url: string,
  householdCategories: readonly string[],
  videoPath?: string | null
): Promise<FullRecipeInsertDTO> {
  videoLogger.info({ url, title: metadata.title }, "Starting AI video recipe extraction");

  const visualContent = await readVideoFrames(videoPath, metadata);

  return extractOneRecipe(
    transcript,
    metadata,
    recipeId,
    url,
    householdCategories,
    visualContent,
    null
  );
}

/**
 * Extract every recipe a video holds: one for each dish it prepares, or a single
 * one for a video with one dish. A dish takes its title from the listing, and the
 * first dish keeps the import's recipe ID; the others get IDs of their own.
 *
 * A dish whose extraction fails is left out and the others are kept. The call
 * fails only when no dish comes through.
 *
 * @returns The recipes in the order the video shows their dishes; never empty.
 */
export async function extractDishRecipesFromVideo(
  transcript: string,
  metadata: VideoMetadata,
  recipeId: string,
  url: string,
  householdCategories: readonly string[],
  videoPath?: string | null
): Promise<VideoDishRecipe[]> {
  videoLogger.info({ url, title: metadata.title }, "Starting AI video recipe extraction");

  const visualContent = await readVideoFrames(videoPath, metadata);
  const titles = await listVideoDishes(transcript, metadata, url);

  if (titles.length < 2) {
    const recipe = await extractOneRecipe(
      transcript,
      metadata,
      recipeId,
      url,
      householdCategories,
      visualContent,
      null
    );

    return [{ recipeId, recipe: withoutPlaceholderSteps(recipe) }];
  }

  videoLogger.info(
    { url, dishes: titles.length },
    "The video shows several dishes, extracting one recipe for each"
  );

  const dishes: VideoDishRecipe[] = [];
  let lastError: unknown = null;

  for (const [index, title] of titles.entries()) {
    const dishRecipeId = index === 0 ? recipeId : randomUUID();

    try {
      const recipe = await extractOneRecipe(
        transcript,
        metadata,
        dishRecipeId,
        url,
        householdCategories,
        visualContent,
        { title, count: titles.length }
      );

      dishes.push({
        recipeId: dishRecipeId,
        recipe: withoutPlaceholderSteps({ ...recipe, name: title }),
      });
    } catch (error) {
      lastError = error;
      // The dish stores nothing, but its thumbnail may already be downloaded.
      await deleteRecipeImagesDir(dishRecipeId);
      videoLogger.warn(
        { url, dish: title, err: error },
        "Dish extraction failed, the other dishes are kept"
      );
    }
  }

  if (dishes.length === 0) {
    throw lastError instanceof Error
      ? lastError
      : new AIResponseError("No dish of the video could be extracted.");
  }

  return dishes;
}
