// @vitest-environment node
/**
 * A placeholder step ("the video shows no procedure") is not a cooking step, so a
 * video recipe holding only that placeholder still lets the transcript be tried.
 */
import { describe, expect, it } from "vitest";

import type { FullRecipeInsertDTO } from "@norish/shared/contracts/dto/recipe";
import { hasCookingSteps, isPlaceholderStep } from "@norish/api/video/cooking-steps";

function recipeWithSteps(...steps: string[]): FullRecipeInsertDTO {
  return {
    steps: steps.map((step, index) => ({ step, order: index, systemUsed: "metric" })),
  } as unknown as FullRecipeInsertDTO;
}

describe("isPlaceholderStep", () => {
  it("recognises the placeholder the extraction writes", () => {
    expect(isPlaceholderStep("El video no muestra el procedimiento.")).toBe(true);
    expect(isPlaceholderStep("El vídeo no muestra la preparación.")).toBe(true);
  });

  it("keeps real cooking steps", () => {
    expect(isPlaceholderStep("Sellamos la pechuga por todos lados.")).toBe(false);
  });
});

describe("hasCookingSteps", () => {
  it("is false for a recipe with only the placeholder", () => {
    expect(hasCookingSteps(recipeWithSteps("El video no muestra el procedimiento."))).toBe(false);
  });

  it("is false for a recipe without steps", () => {
    expect(hasCookingSteps(recipeWithSteps())).toBe(false);
  });

  it("is true when a real step sits beside the placeholder", () => {
    expect(
      hasCookingSteps(
        recipeWithSteps("El video no muestra el procedimiento.", "Sellamos la pechuga.")
      )
    ).toBe(true);
  });
});
