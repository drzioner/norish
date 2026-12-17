ALTER TABLE "recipes" DROP CONSTRAINT "uq_recipes_url_user";--> statement-breakpoint
ALTER TABLE "recipes" ADD COLUMN "dish_index" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "uq_recipes_url_user_dish" UNIQUE("url","user_id","dish_index");