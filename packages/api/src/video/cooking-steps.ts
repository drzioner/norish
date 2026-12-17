import type { FullRecipeInsertDTO } from "@norish/shared/contracts/dto/recipe";

import type { VideoDishRecipe } from "./types";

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

/** Whether every dish of a caption read has its cooking steps, so no transcript is needed. */
export function everyDishHasCookingSteps(dishes: readonly VideoDishRecipe[]): boolean {
  return dishes.every((dish) => hasCookingSteps(dish.recipe));
}

/** Whether a transcript read gave at least one dish its cooking steps. */
export function someDishHasCookingSteps(dishes: readonly VideoDishRecipe[]): boolean {
  return dishes.some((dish) => hasCookingSteps(dish.recipe));
}

/**
 * The recipe without its placeholder steps, numbered again from one. A dish
 * with real steps is not left with a placeholder the extraction wrote for it.
 */
export function withoutPlaceholderSteps(recipe: FullRecipeInsertDTO): FullRecipeInsertDTO {
  const steps = (recipe.steps ?? []).filter((step) => !isPlaceholderStep(step.step));

  return { ...recipe, steps: steps.map((step, index) => ({ ...step, order: index + 1 })) };
}
