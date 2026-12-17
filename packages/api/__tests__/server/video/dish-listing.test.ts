// @vitest-environment node
/**
 * A video that shows several dishes yields one recipe for each: the dishes are
 * listed first, each gets its own title, and a placeholder never stands as a step.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { VideoMetadata } from "@norish/api/video/types";
import { buildVideoExtractionSections } from "@norish/api/parser/extraction-prompts";
import { cleanDishTitles, listVideoDishes, MAX_VIDEO_DISHES } from "@norish/api/video/dishes";
import { extractDishRecipesFromVideo } from "@norish/api/video/normalizer";

const boundary = vi.hoisted(() => ({
  generateStructured: vi.fn(),
}));

vi.mock("@norish/shared-server/ai/runtime/runtime", () => ({
  generateStructured: boundary.generateStructured,
}));
vi.mock("@norish/api/parser/extraction-normalizer", () => ({
  validateExtractionOutput: () => ({ valid: true }),
  getExtractionLogContext: () => ({}),
  normalizeExtractionOutput: async (jsonLd: { name: string; steps: string[] }) => ({
    name: jsonLd.name,
    steps: jsonLd.steps.map((step, index) => ({ step, order: index + 1, systemUsed: "metric" })),
  }),
}));
vi.mock("@norish/shared-server/ai/enrichment/verification", () => ({
  asDecisionState: (value: unknown) => value,
  shadowScore: vi.fn(),
}));
vi.mock("@norish/shared-server/media/storage", () => ({
  downloadImage: vi.fn().mockResolvedValue("recipes/recipe/image.jpg"),
  deleteRecipeImagesDir: vi.fn(),
}));
vi.mock("@norish/shared-server/logger", () => {
  const logger = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const childLogger = { ...logger, child: () => childLogger };

  return { videoLogger: logger, parserLogger: childLogger };
});

const metadata: VideoMetadata = {
  title: "Menú navideño",
  description: "Tres platos para la cena.",
  duration: 328,
  thumbnail: "",
  videoStream: "present",
};

/** The dish a recipe call was asked for, read from the sections it was sent. */
function dishAsked(sections: string[]): string | null {
  const focus = sections.find((section) => section.startsWith("DISH:"));

  return focus?.match(/"([^"]+)"/)?.[1] ?? null;
}

beforeEach(() => {
  boundary.generateStructured.mockReset();
  boundary.generateStructured.mockImplementation(
    async (options: { schema: { shape: Record<string, unknown> }; sections: string[] }) => {
      if ("dishes" in options.schema.shape) {
        return { dishes: [{ title: "Arroz con aceitunas" }, { title: "Ensalada de fideos" }] };
      }

      const dish = dishAsked(options.sections);

      if (dish === "Ensalada de fideos") {
        return { name: "Ensalada", steps: ["El video no muestra el procedimiento."] };
      }

      return { name: dish ?? "Menú", steps: ["Cocer el arroz.", "Servir."] };
    }
  );
});

describe("cleanDishTitles", () => {
  it("drops blanks, repeats and the video's own title, and trims the rest", () => {
    expect(
      cleanDishTitles(
        ["  Arroz  con aceitunas ", "arroz con aceitunas", "", "Menú navideño", "Ensalada"],
        "Menú navideño"
      )
    ).toEqual(["Arroz con aceitunas", "Ensalada"]);
  });

  it("keeps at most the maximum number of dishes", () => {
    const titles = Array.from({ length: MAX_VIDEO_DISHES + 3 }, (_, i) => `Plato ${i}`);

    expect(cleanDishTitles(titles, "Video")).toHaveLength(MAX_VIDEO_DISHES);
  });
});

describe("listVideoDishes", () => {
  it("returns the cleaned titles of the dishes the video lists", async () => {
    await expect(listVideoDishes("transcript", metadata, "https://x")).resolves.toEqual([
      "Arroz con aceitunas",
      "Ensalada de fideos",
    ]);
  });

  it("returns no titles when the listing fails, so the video is one recipe", async () => {
    boundary.generateStructured.mockRejectedValueOnce(new Error("provider unavailable"));

    await expect(listVideoDishes("transcript", metadata, "https://x")).resolves.toEqual([]);
  });
});

describe("extractDishRecipesFromVideo", () => {
  it("yields one recipe per dish, each named by its dish and free of placeholder steps", async () => {
    const dishes = await extractDishRecipesFromVideo(
      "transcript",
      metadata,
      "recipe-1",
      "https://x",
      []
    );

    expect(dishes.map((dish) => dish.recipe.name)).toEqual([
      "Arroz con aceitunas",
      "Ensalada de fideos",
    ]);
    expect(dishes[0]!.recipeId).toBe("recipe-1");
    expect(dishes[1]!.recipeId).not.toBe("recipe-1");
    expect(dishes[1]!.recipe.steps).toEqual([]);
    expect(dishes[0]!.recipe.steps.map((step) => step.order)).toEqual([1, 2]);
  });

  it("extracts a single recipe, under the import's ID, when the video shows one dish", async () => {
    boundary.generateStructured.mockReset();
    boundary.generateStructured.mockImplementation(
      async (options: { schema: { shape: Record<string, unknown> } }) =>
        "dishes" in options.schema.shape
          ? { dishes: [{ title: "Arroz" }] }
          : { name: "Arroz", steps: ["Cocer."] }
    );

    const dishes = await extractDishRecipesFromVideo(
      "transcript",
      metadata,
      "recipe-1",
      "https://x",
      []
    );

    expect(dishes).toHaveLength(1);
    expect(dishes[0]!.recipeId).toBe("recipe-1");
    expect(dishes[0]!.recipe.name).toBe("Arroz");
  });
});

describe("the dish sections of the extraction", () => {
  it("tells the model which dish to extract, when a dish is given", () => {
    const sections = buildVideoExtractionSections("transcript", {
      url: "https://x",
      title: metadata.title,
      duration: metadata.duration,
      categories: [],
      dish: { title: "Arroz con aceitunas", count: 3 },
    });

    expect(sections.join("\n")).toContain('Extract only the recipe for "Arroz con aceitunas"');
  });

  it("leaves the dish instruction out of a video with one recipe", () => {
    const sections = buildVideoExtractionSections("transcript", {
      url: "https://x",
      title: metadata.title,
      duration: metadata.duration,
      categories: [],
    });

    expect(sections.join("\n")).not.toContain("DISH:");
  });
});
