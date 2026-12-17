/**
 * Recipe Import Worker
 *
 * Processes recipe import jobs from the queue.
 */

import type { Job } from "bullmq";

import type { RecipeImportJobData } from "@norish/queue/contracts/job-types";
import type { FullRecipeInsertDTO } from "@norish/shared/contracts/dto/recipe";
import { dashboardRecipe, findRecipeIdByUrlForAccount } from "@norish/db";
import { listCategoryNamesForHousehold } from "@norish/db/repositories/categories";
import { getDecryptedTokensByUserId } from "@norish/db/repositories/site-auth-tokens";
import { requireQueueApiHandler } from "@norish/queue/api-handlers";
import { createLogger } from "@norish/shared-server/logger";
import { accountAudience, policyAudience } from "@norish/shared-server/realtime/audience";
import { recipes } from "@norish/shared-server/realtime/recipes";
import { createImportedRecipe } from "@norish/shared-server/recipes/imported-recipe";
import {
  NOT_A_RECIPE_REASON,
  PRIVATE_ADDRESS_REASON,
} from "@norish/shared/contracts/realtime/recipes";
import { ErrorWithDetail } from "@norish/shared/lib/error-extensions";
import { credentialSetsForUrl, rotateCredentialSet } from "@norish/shared/lib/site-auth-tokens";
import { withTimeout } from "@norish/shared/lib/with-timeout";

import { publishCreatedDish, publishImported } from "../announce-import";
import { RECIPE_IMPORT_PROCESSING_TIMEOUT_MS } from "../config";
import {
  createWorker,
  isFinalFailure,
  isUnrecoverableAIFailure,
  unrecoverable,
} from "../create-worker";
import { announceUsableRecipe } from "../enrichment/announce";
import { deleteUnstoredRecipeMedia } from "../import-cleanup";
import { importerHouseholdId } from "../importer-household";
import { completeStep, reportStep } from "../job-steps";
import { QUEUE_NAMES } from "../queue-names";

const log = createLogger("worker:recipe-import");

/**
 * Process a single recipe import job.
 * Resolves to the recipe the import ended on, an existing one for a known URL.
 */
async function processImportJob(job: Job<RecipeImportJobData>): Promise<string> {
  const parseRecipeFromUrl = requireQueueApiHandler("parseRecipeFromUrl");
  const { url, recipeId, userId } = job.data;

  log.info(
    { jobId: job.id, url, recipeId, attempt: job.attemptsMade + 1 },
    "Processing recipe import job"
  );

  // Emit import started event
  const started = await accountAudience(userId);

  if (started) void recipes.publish("importStarted", { recipeId, url }, started);

  // Check if recipe already exists (policy-aware)
  await reportStep(job, "dedupe-check");
  const existingRecipeId = await findRecipeIdByUrlForAccount(url, userId);

  await completeStep(job, { alreadyExists: existingRecipeId !== null });

  if (existingRecipeId) {
    const dashboardDto = await dashboardRecipe(existingRecipeId);

    if (dashboardDto) {
      log.info({ jobId: job.id, existingRecipeId }, "Recipe already exists, returning existing");

      // Include pendingRecipeId so client can remove the skeleton
      // Show imported toast since no processing will follow for existing recipes
      void recipes.publish(
        "imported",
        {
          recipe: dashboardDto,
          pendingRecipeId: recipeId,
          toast: "imported",
        },
        await policyAudience(dashboardDto.householdId)
      );
    }

    return existingRecipeId;
  }

  // No allergy list is fetched here: extraction reads the source, and allergy
  // detection runs afterwards as its own enrichment kind.

  const householdId = await importerHouseholdId(userId);
  const householdCategories = await listCategoryNamesForHousehold(householdId);
  // One site login per import, and the job records which: an import that dies
  // on an expired or rate-limited account has to be able to name it.
  const sets = credentialSetsForUrl(await getDecryptedTokensByUserId(userId), url);
  const credentials = rotateCredentialSet(sets);

  await reportStep(
    job,
    "parsing",
    credentials
      ? { siteAuth: { account: credentials.account, ofAccounts: sets.length } }
      : undefined
  );
  const parseResult = await withTimeout(
    () =>
      parseRecipeFromUrl(url, recipeId, {
        forceAI: job.data.forceAI,
        tokens: credentials?.tokens,
        householdCategories,
      }),
    RECIPE_IMPORT_PROCESSING_TIMEOUT_MS,
    "Recipe import parsing"
  ).catch(async (error: unknown) => {
    // A parse that fails with what the parser saw (the Python parser's reply
    // and a summary of the page) leaves it on the parsing step, so the job
    // monitor shows why.
    if (error instanceof ErrorWithDetail) await completeStep(job, error.detail);
    // A Decision Model verdict or a refused private address would only repeat on a refetch.
    if (
      error instanceof Error &&
      (error.message === NOT_A_RECIPE_REASON || error.message === PRIVATE_ADDRESS_REASON)
    ) {
      throw unrecoverable(error);
    }

    throw isUnrecoverableAIFailure(error) ? unrecoverable(error) : error;
  });

  log.debug({ parseResult }, "Recipe parse result");
  if (!parseResult.recipe) {
    throw new Error("Failed to parse recipe from URL");
  }

  const incomplete = parseResult.incomplete ? { incomplete: true as const } : {};

  await completeStep(job, {
    usedAI: parseResult.usedAI,
    ...incomplete,
    ...parseResult.parserDiagnostics,
  });

  await reportStep(job, "saving");
  // The first dish is the import's own recipe; a video's other dishes follow it below.
  const dishes = parseResult.dishes ?? [{ recipeId, recipe: parseResult.recipe }];
  const first = dishes[0];

  if (!first) throw new Error("The import yielded no recipe");

  const otherDishes = dishes.slice(1);
  // The Dish Colour is taken from the image the import just stored.
  const created = await createImportedRecipe(
    first.recipeId,
    userId,
    householdId,
    first.recipe
  ).catch(async (error: unknown) => {
    // No dish of the video is stored, so the media of every one of them goes.
    await deleteUnstoredRecipeMedia(dishes.map((dish) => dish.recipeId));

    throw error;
  });
  const createdId = created?.recipeId;

  if (!createdId) {
    throw new Error("Failed to save imported recipe");
  }

  const dashboardDto = await dashboardRecipe(createdId);

  if (dashboardDto) {
    log.info(
      { jobId: job.id, recipeId: createdId, url, usedAI: parseResult.usedAI },
      "Recipe imported successfully"
    );

    // Import success is terminal here: enrichment is enrolled independently and
    // cannot roll it back, delay it, or change the toast the user sees.
    await publishImported(dashboardDto, { pendingRecipeId: recipeId, ...incomplete });
  }

  await announceUsableRecipe(created, { userId, householdId });

  // Each further dish is saved after the first, so its dish index follows the
  // first and no dish of the video takes another's place under the URL.
  for (const dish of otherDishes) {
    await saveOtherDish(dish, url, userId, householdId);
  }

  return createdId;
}

/**
 * Save one more dish of a video as its own recipe. A dish that fails is logged and left out:
 * the import's recipe and the dishes saved so far stand.
 */
async function saveOtherDish(
  dish: { recipeId: string; recipe: FullRecipeInsertDTO },
  url: string,
  userId: string,
  householdId: string
): Promise<void> {
  try {
    const created = await createImportedRecipe(dish.recipeId, userId, householdId, dish.recipe);

    if (!created) throw new Error("Failed to save a dish of the video");

    const dashboardDto = await dashboardRecipe(created.recipeId);

    if (dashboardDto) await publishCreatedDish(dashboardDto);

    await announceUsableRecipe(created, { userId, householdId });

    log.info({ url, recipeId: created.recipeId }, "Saved another dish of the video");
  } catch (error) {
    log.warn({ url, recipeId: dish.recipeId, err: error }, "Could not save a dish of the video");

    await deleteUnstoredRecipeMedia([dish.recipeId]);
  }
}

/**
 * Handle job failure.
 * Emits failed event if this was the final attempt.
 */
async function handleJobFailed(
  job: Job<RecipeImportJobData> | undefined,
  error: Error
): Promise<void> {
  if (!job) return;

  const { url, recipeId, userId } = job.data;
  const isFinal = isFinalFailure(job, error);

  await deleteUnstoredRecipeMedia([recipeId]);

  if (isFinal) {
    // Emit failed event to remove skeleton
    const audience = await accountAudience(userId);

    if (!audience) return;
    void recipes.publish(
      "failed",
      {
        reason: error.message || "Failed to import recipe after multiple attempts",
        recipeId,
        url,
      },
      audience
    );
  }
}

// Exported for tests, like the other import workers' processors.
export const processRecipeImportJob = (job: Job<RecipeImportJobData>) =>
  withTimeout(
    () => processImportJob(job),
    RECIPE_IMPORT_PROCESSING_TIMEOUT_MS,
    "Recipe import job"
  );

export function startRecipeImportWorker(): void {
  createWorker(QUEUE_NAMES.RECIPE_IMPORT, processRecipeImportJob, { onFailed: handleJobFailed });
}
