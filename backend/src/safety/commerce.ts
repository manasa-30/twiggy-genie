import crypto from "node:crypto";
import { Cart, Confirmation, Dish, Order, Restaurant, User } from "../models/index.js";

export function normalizeAllergen(value: string): string {
  return String(value)
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/s$/i, "");
}

export function assertSafeDish(dish: any, profile: any) {
  const veg = dish.veg_type ? dish.veg_type === "veg" : dish.vegetarian === true;
  const eggOrVeg = dish.veg_type
    ? dish.veg_type === "veg" || dish.veg_type === "egg"
    : dish.vegetarian === true;
  const jain = dish.jain_friendly ?? dish.jainFriendly;

  if (dish.available === false) throw new Error(`${dish.name} is unavailable`);
  if (profile.diet === "veg" && !veg) throw new Error("Dietary restriction: vegetarian dishes only");
  if (profile.diet === "jain" && jain !== true) throw new Error("Dietary restriction: Jain-compatible dishes only");
  if (profile.diet === "eggetarian" && !eggOrVeg) throw new Error("Dietary restriction violated: vegetarian or egg dishes only");

  if (!Array.isArray(dish.allergens) || dish.allergens.some((a: any) => typeof a !== "string")) {
    throw new Error(`Allergen information for ${dish.name} is unknown`);
  }

  const blocked = (profile.allergens || []).map((b: string) => normalizeAllergen(b)).filter(Boolean);
  const found = dish.allergens.filter((a: string) => blocked.includes(normalizeAllergen(a)));
  if (found.length) throw new Error(`Allergen restriction: ${found.join(", ")}`);
}

export function isSafeDish(dish: any, profile: any): boolean {
  try {
    assertSafeDish(dish, profile);
    return true;
  } catch {
    return false;
  }
}

export function travelMinutes(restaurant: any, profile: any): number {
  const centers: Record<string, [number, number]> = {
    bengaluru: [12.9716, 77.5946],
    mumbai: [19.076, 72.8777],
    delhi: [28.6139, 77.209],
    hyderabad: [17.385, 78.4867],
    chennai: [13.0827, 80.2707],
    pune: [18.5204, 73.8567]
  };
  const center = centers[String(profile?.city || "").toLowerCase()];
  const lat = profile?.lat ?? center?.[0];
  const lng = profile?.lng ?? center?.[1];
  if (lat == null || lng == null || restaurant?.lat == null || restaurant?.lng == null) return 25;
  const rad = (n: number) => (n * Math.PI) / 180;
  const dlat = rad(lat - restaurant.lat);
  const dlng = rad(lng - restaurant.lng);
  const a =
    Math.sin(dlat / 2) ** 2 +
    Math.cos(rad(restaurant.lat)) * Math.cos(rad(lat)) * Math.sin(dlng / 2) ** 2;
  const km = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.ceil((km / 20) * 60 + 5);
}

export async function cartSummary(userId: string, profile: any) {
  const cart = await Cart.findOne({ userId });
  if (!cart || !cart.items.length) throw new Error("Cart is empty");

  const lines: any[] = [];
  let prep = 0;
  let restaurantId = "";
  let restaurantDoc: any = null;

  const dishIds = cart.items.map((item: any) => item.dishId);
  const dishes: any[] = await Dish.find({ _id: { $in: dishIds } });
  const dishMap = new Map(dishes.map((d) => [String(d._id), d]));

  for (const item of cart.items) {
    const dish: any = dishMap.get(String(item.dishId));
    if (!dish) throw new Error("Dish no longer exists");
    assertSafeDish(dish, profile);
    const rid = String(dish.restaurant_id || dish.restaurantId);
    if (restaurantId && restaurantId !== rid) {
      throw new Error("A cart can contain dishes from one restaurant only");
    }
    if (!restaurantId) {
      restaurantId = rid;
      restaurantDoc = await Restaurant.findById(rid);
      if (!restaurantDoc || restaurantDoc.available === false || !(restaurantDoc.is_open ?? restaurantDoc.isOpen)) {
        throw new Error("Restaurant is closed or unavailable");
      }
    }
    prep = Math.max(prep, dish.prep_minutes || dish.preparationMinutes || 0);
    lines.push({
      dishId: dish._id,
      name: dish.name,
      price: dish.price,
      quantity: item.quantity,
      restaurantName: restaurantDoc.name
    });
  }

  const subtotal = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  const charges = subtotal ? Math.max(0, Math.round(subtotal * 0.05)) : 0;
  const total = subtotal + charges;
  const user: any = await User.findById(userId);
  const travel = travelMinutes(restaurantDoc, user?.profile ?? profile);
  const hash = crypto
    .createHash("sha256")
    .update(JSON.stringify(lines.map((line) => [String(line.dishId), line.quantity, line.price])))
    .digest("hex");

  return {
    cart,
    lines,
    subtotal,
    charges,
    total,
    etaMinutes: prep + travel,
    hash,
    restaurantId,
    restaurantName: restaurantDoc?.name || ""
  };
}

export async function addSafeDishToCart(user: any, dish: any, quantity: number) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
    throw new Error("Quantity must be an integer between 1 and 20");
  }
  assertSafeDish(dish, user.profile);
  const restaurant: any = await Restaurant.findById(dish.restaurant_id || dish.restaurantId);
  if (!restaurant || restaurant.available === false || !(restaurant.is_open ?? restaurant.isOpen)) {
    throw new Error("Restaurant is closed or unavailable");
  }

  const cart: any = (await Cart.findOne({ userId: user._id })) || new Cart({ userId: user._id, items: [] });
  const before = cart.items.map((i: any) => ({ dishId: i.dishId, quantity: i.quantity }));
  const existing = cart.items.find((i: any) => i.dishId === dish._id);
  if (existing) {
    if (existing.quantity + quantity > 20) {
      throw new Error("Maximum quantity per dish is 20");
    }
    existing.quantity += quantity;
  } else {
    cart.items.push({ dishId: dish._id, quantity });
  }
  cart.updatedAt = new Date();
  await cart.save();

  try {
    const summary = await cartSummary(String(user._id), user.profile);
    if (summary.total > user.profile.budget) {
      throw new Error("Cart exceeds your profile budget");
    }
    return summary;
  } catch (error) {
    cart.items = before as any;
    await cart.save();
    throw error;
  }
}

export async function placeConfirmedOrder(
  user: any,
  confirmationId: string,
  highValueConfirmed = false
) {
  const claimed: any = await Confirmation.findOneAndUpdate(
    {
      id: confirmationId,
      userId: user._id,
      used: false,
      expiresAt: { $gt: new Date() }
    },
    { $set: { used: true } },
    { returnDocument: "after" }
  );

  if (!claimed) {
    throw new Error("Confirmation is invalid, expired, or already used");
  }

  let summary: any;
  try {
    summary = await cartSummary(String(user._id), user.profile);
    if (summary.total > user.profile.budget) {
      throw new Error("Cart exceeds your profile budget");
    }
    if (summary.hash !== claimed.cartHash || summary.total !== claimed.total) {
      throw new Error("Cart changed after preview; preview again");
    }
    if (summary.total > 2000 && highValueConfirmed !== true) {
      throw new Error("Orders above ₹2,000 require an additional explicit confirmation");
    }
  } catch (error) {
    // Allow retry only when validation failed before creating an order
    await Confirmation.updateOne({ _id: claimed._id }, { $set: { used: false } });
    throw error;
  }

  const order = await Order.create({
    userId: user._id,
    restaurantId: summary.restaurantId,
    restaurantName: summary.restaurantName,
    items: summary.lines,
    subtotal: summary.subtotal,
    charges: summary.charges,
    total: summary.total,
    status: "PLACED",
    etaMinutes: summary.etaMinutes
  });

  await Cart.deleteOne({ userId: user._id });
  return order;
}

export function parseOptionalFiniteNumber(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || String(value).trim() === "") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${label} must be a valid number`);
  return parsed;
}
