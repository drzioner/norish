import type { FullRecipeInsertDTO } from "@norish/shared/contracts/dto/recipe";
import type { SiteAuthTokenDecryptedDto } from "@norish/shared/contracts/dto/site-auth-tokens";
import { cleanupFile } from "@norish/api/video/cleanup";
import {
  downloadVideo,
  downloadVideoAudio,
  getFfmpegPath,
  getVideoMetadata,
  validateVideoLength,
} from "@norish/api/video/yt-dlp";
import { videoLogger as log } from "@norish/shared-server/logger";
import {
  convertToMp4,
  deleteRecipeImagesDir,
  saveVideoFile,
} from "@norish/shared-server/media/storage";

import type {
  VideoDishRecipe,
  VideoMetadata,
  VideoProcessor,
  VideoProcessorContext,
} from "./types";
import { everyDishHasCookingSteps, someDishHasCookingSteps } from "./cooking-steps";

/**
 * Saved video result with path and duration.
 */
export interface SavedVideo {
  video: string;
  duration: number | null;
}

/**
 * Abstract base class for video processors.
 * Provides common utilities for downloading, saving, and cleaning up videos.
 */
export abstract class BaseVideoProcessor implements VideoProcessor {
  abstract readonly name: string;

  abstract process(context: VideoProcessorContext): Promise<VideoDishRecipe[]>;

  /**
   * Get video metadata from URL.
   */
  protected async getMetadata(
    url: string,
    tokens?: SiteAuthTokenDecryptedDto[],
    options?: { photoPosts?: boolean }
  ): Promise<VideoMetadata> {
    return getVideoMetadata(url, tokens, options);
  }

  /**
   * Validate video length against configured maximum.
   */
  protected async validateLength(
    url: string,
    tokens?: SiteAuthTokenDecryptedDto[],
    options?: { photoPosts?: boolean }
  ): Promise<void> {
    await validateVideoLength(url, tokens, options);
  }

  /**
   * Download video file and convert to MP4 if needed.
   * Returns the file path or null if download fails.
   */
  protected async downloadAndConvertVideo(
    url: string,
    tokens?: SiteAuthTokenDecryptedDto[]
  ): Promise<string | null> {
    try {
      log.info({ url }, "Downloading video file");
      const downloadedVideo = await downloadVideo(url, tokens);

      const ffmpegPath = getFfmpegPath();
      const convertResult = await convertToMp4(downloadedVideo.filePath, ffmpegPath);

      log.info(
        { method: convertResult.method, converted: convertResult.converted },
        "Video conversion complete"
      );

      return convertResult.filePath;
    } catch (err) {
      log.warn({ err }, "Failed to download/convert video file");

      return null;
    }
  }

  /**
   * Download audio from video for transcription.
   */
  protected async downloadAudio(
    url: string,
    tokens?: SiteAuthTokenDecryptedDto[]
  ): Promise<string> {
    return downloadVideoAudio(url, tokens);
  }

  /**
   * Save video file to recipe directory.
   */
  protected async saveVideo(
    videoPath: string,
    recipeId: string,
    duration: number | undefined
  ): Promise<SavedVideo | null> {
    try {
      const savedVideo = await saveVideoFile(videoPath, recipeId, duration);

      log.info({ video: savedVideo.video }, "Video saved to recipe directory");

      return savedVideo;
    } catch (err) {
      // The recipe is kept without its video; logged as an error so the loss shows up.
      log.error({ err, recipeId }, "Failed to save video file, keeping the recipe without it");

      return null;
    }
  }

  /**
   * Cleanup temporary files.
   */
  protected async cleanup(...paths: (string | null | undefined)[]): Promise<void> {
    for (const path of paths) {
      if (path) {
        await cleanupFile(path);
      }
    }
  }

  /**
   * Whether a caption read is complete enough to stand without a transcript:
   * every dish it lists has its cooking steps.
   */
  protected isCompleteCaptionRead(dishes: readonly VideoDishRecipe[]): boolean {
    return everyDishHasCookingSteps(dishes);
  }

  /**
   * A caption read without steps still tries the transcript for its method, and is
   * kept when the transcript brings no dish with steps or fails.
   */
  protected async withTranscriptSteps(
    captionDishes: VideoDishRecipe[] | null,
    fromTranscript: () => Promise<VideoDishRecipe[]>
  ): Promise<VideoDishRecipe[]> {
    if (!captionDishes) return fromTranscript();

    try {
      const dishes = await fromTranscript();

      if (someDishHasCookingSteps(dishes)) {
        await this.discardDishMedia(captionDishes, dishes);

        return dishes;
      }

      await this.discardDishMedia(dishes, captionDishes);

      return captionDishes;
    } catch (err) {
      log.warn({ err }, "Transcription failed, keeping the caption recipe without steps");

      return captionDishes;
    }
  }

  /**
   * Remove the stored media of dishes that are not kept. A recipe ID the kept dishes
   * use stays, since the import's own recipe ID is shared by the first dish of each read.
   */
  private async discardDishMedia(
    discarded: readonly VideoDishRecipe[],
    kept: readonly VideoDishRecipe[]
  ): Promise<void> {
    const keptIds = new Set(kept.map((dish) => dish.recipeId));

    for (const dish of discarded) {
      if (!keptIds.has(dish.recipeId)) await deleteRecipeImagesDir(dish.recipeId);
    }
  }

  /**
   * Save the downloaded video once for each dish: every recipe shows its own copy.
   */
  protected async attachVideo(
    dishes: VideoDishRecipe[],
    videoPath: string | null,
    duration: number
  ): Promise<VideoDishRecipe[]> {
    if (!videoPath) return dishes;

    for (const dish of dishes) {
      const savedVideo = await this.saveVideo(videoPath, dish.recipeId, duration);

      this.addVideoToRecipe(dish.recipe, savedVideo);
    }

    return dishes;
  }

  /**
   * Add saved video to recipe if available.
   */
  protected addVideoToRecipe(
    recipe: FullRecipeInsertDTO,
    savedVideo: SavedVideo | null
  ): FullRecipeInsertDTO {
    if (savedVideo) {
      recipe.videos = [{ video: savedVideo.video, duration: savedVideo.duration ?? 0, order: 0 }];
    }

    return recipe;
  }
}
