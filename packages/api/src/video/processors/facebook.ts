import { videoLogger as log } from "@norish/shared-server/logger";

import type { VideoDishRecipe, VideoProcessorContext } from "../types";
import { InstagramProcessor } from "./instagram";

/**
 * Facebook video processor.
 * Mirrors Instagram behavior: OCR + description for images, transcription fallback for videos.
 */
export class FacebookProcessor extends InstagramProcessor {
  override readonly name = "FacebookProcessor";

  override async process(context: VideoProcessorContext): Promise<VideoDishRecipe[]> {
    log.info({ url: context.url }, "Processing Facebook post (using Instagram logic)");

    return super.process(context);
  }
}
