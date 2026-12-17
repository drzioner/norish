import { buildVideoDishListSections } from "@norish/api/parser/extraction-prompts";
import { videoDishListSchema } from "@norish/api/parser/extraction.schema";
import { generateStructured } from "@norish/shared-server/ai/runtime/runtime";
import { videoLogger } from "@norish/shared-server/logger";

import type { VideoMetadata } from "./types";

/** A post shows at most this many dishes: a longer list is a noisy read, not a menu. */
export const MAX_VIDEO_DISHES = 6;

/**
 * The dish titles the model listed, cleaned: no blanks, no repeats, no title that is
 * the video's own, and at most MAX_VIDEO_DISHES of them.
 */
export function cleanDishTitles(titles: readonly string[], videoTitle: string): string[] {
  const videoKey = videoTitle.replace(/\s+/g, " ").trim().toLocaleLowerCase();
  const seen = new Set<string>();
  const clean: string[] = [];

  for (const raw of titles) {
    const title = raw.replace(/\s+/g, " ").trim();
    const key = title.toLocaleLowerCase();

    if (!title || key === videoKey || seen.has(key)) continue;

    seen.add(key);
    clean.push(title);
  }

  return clean.slice(0, MAX_VIDEO_DISHES);
}

/**
 * The dishes a video prepares, read from its transcript and description.
 *
 * Returns no titles when the listing fails: the video then yields one recipe, as
 * before dishes were listed, so a failed listing never costs the import.
 */
export async function listVideoDishes(
  transcript: string,
  metadata: VideoMetadata,
  url: string
): Promise<string[]> {
  try {
    const listing = await generateStructured({
      prompt: "recipe-extraction",
      schema: videoDishListSchema,
      sections: buildVideoDishListSections(transcript, {
        url,
        title: metadata.title,
        description: metadata.description,
        duration: metadata.duration,
        uploader: metadata.uploader,
      }),
    });

    const titles = cleanDishTitles(
      listing.dishes.map((dish) => dish.title),
      metadata.title
    );

    videoLogger.info({ url, dishes: titles.length }, "Listed the dishes the video prepares");

    return titles;
  } catch (error) {
    videoLogger.warn(
      { url, err: error },
      "Dish listing failed, the video is extracted as one recipe"
    );

    return [];
  }
}
