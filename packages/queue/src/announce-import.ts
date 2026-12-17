import type { RecipeDashboardDTO } from "@norish/shared/contracts";
import {
  policyAudience,
  shareAudiences,
  sharedCard,
} from "@norish/shared-server/realtime/audience";
import { recipes } from "@norish/shared-server/realtime/recipes";

/** An import's new recipe: its household hears it imported, with its toast and placeholder; the
 * households it shares recipes with hear only that a recipe arrived. */
/** Another dish of an import's video: its household's lists hear it created, and the households
 * it shares recipes with hear a card for it, as for the import's own recipe. */
export async function publishCreatedDish(recipe: RecipeDashboardDTO): Promise<void> {
  void recipes.publish("created", { recipe }, await policyAudience(recipe.householdId));

  for (const audience of await shareAudiences(recipe.householdId)) {
    void recipes.publish("created", { recipe: sharedCard(recipe) }, audience);
  }
}

export async function publishImported(
  recipe: RecipeDashboardDTO,
  own: { pendingRecipeId: string; incomplete?: true }
): Promise<void> {
  void recipes.publish(
    "imported",
    { recipe, ...own, toast: "imported" },
    await policyAudience(recipe.householdId)
  );

  for (const audience of await shareAudiences(recipe.householdId)) {
    void recipes.publish("created", { recipe: sharedCard(recipe) }, audience);
  }
}
