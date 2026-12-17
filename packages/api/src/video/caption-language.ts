/**
 * Build the yt-dlp pattern that selects caption tracks for a language.
 *
 * Video metadata reports a regional tag ("es-US"), but YouTube lists its tracks
 * by base language ("es", "es-orig"), so an exact match finds nothing. The pattern
 * takes every track of the base language instead.
 *
 * @param subLang - BCP-47 language tag from the video metadata (e.g. "es-US", "en").
 */
export function captionTrackPattern(subLang: string): string {
  const baseLanguage = subLang.split("-")[0];

  return `${baseLanguage}.*`;
}
