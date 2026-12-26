import "./config.js";
import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import { Restaurant, Dish } from "./models/index.js";

async function readDataset(name: string) {
  return JSON.parse(
    await fs.readFile(new URL(`../../dataset/${name}.json`, import.meta.url), "utf8")
  );
}

export async function seedDatabase(options: { onlyIfEmpty?: boolean } = {}) {
  if (options.onlyIfEmpty) {
    const [restaurantCount, dishCount] = await Promise.all([
      Restaurant.estimatedDocumentCount(),
      Dish.estimatedDocumentCount()
    ]);
    if (restaurantCount > 0 && dishCount > 0) {
      return { skipped: true, restaurants: restaurantCount, dishes: dishCount };
    }
  }

  const [restaurants, dishes] = await Promise.all([
    readDataset("restaurants"),
    readDataset("dishes")
  ]);

  for (const r of restaurants) {
    r._id = r.id;
    r.cuisines = [r.cuisine];
    r.isOpen = r.is_open;
    r.available = r.available ?? true;
  }
  for (const d of dishes) {
    d._id = d.id;
    d.restaurantId = d.restaurant_id;
    d.vegetarian = d.veg_type === "veg";
    d.jainFriendly = d.jain_friendly;
    d.spiceLevel = String(d.spice_level);
    d.preparationMinutes = d.prep_minutes;
    d.available = d.available ?? true;
  }

  await Restaurant.deleteMany({});
  await Dish.deleteMany({});
  await Restaurant.insertMany(restaurants, { ordered: false });
  await Dish.insertMany(dishes, { ordered: false });

  console.log(`Seeded ${restaurants.length} restaurants and ${dishes.length} dishes from dataset JSON.`);
  return { skipped: false, restaurants: restaurants.length, dishes: dishes.length };
}

const isEntry = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isEntry) {
  (async () => {
    await mongoose.connect(process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/twiggy_genie");
    await seedDatabase({ onlyIfEmpty: false });
    await mongoose.disconnect();
  })().catch((error) => {
    console.error("seed_error", error);
    process.exit(1);
  });
}
