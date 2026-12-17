import type { FullRecipeInsertDTO } from "@norish/shared/contracts/dto/recipe";

/**
 * The placeholder the extraction writes when the source names no preparation.
 * It says the video has no procedure, so it is not a cooking step.
 */
const PLACEHOLDER_STEP =
  /\bel (video|vídeo) no muestra (el |la )?(procedimiento|preparaci[oó]n)\b/i;

export function isPlaceholderStep(text: string): boolean {
  return PLACEHOLDER_STEP.test(text);
}

/**
 * Whether a video recipe has at least one real cooking step.
 * A placeholder does not count, so the transcript is still tried for the method.
 */
export function hasCookingSteps(recipe: FullRecipeInsertDTO): boolean {
  return (recipe.steps ?? []).some((step) => !isPlaceholderStep(step.step));
}
