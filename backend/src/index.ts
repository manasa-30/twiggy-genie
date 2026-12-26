import "./config.js";
import express from "express";
import cors from "cors";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { User, Restaurant, Dish, Cart, Order, Confirmation } from "./models/index.js";
import {
  assertSafeDish,
  cartSummary,
  travelMinutes,
  addSafeDishToCart,
  isSafeDish,
  normalizeAllergen,
  placeConfirmedOrder,
  parseOptionalFiniteNumber
} from "./safety/commerce.js";
import { seedDatabase } from "./seed.js";
import { installAgentRoute } from "./agent/route.js";

const app = express();
app.set("trust proxy", 1);

const allowedOrigins = process.env.FRONTEND_URL
  ?.split(",")
  .map((value) => {
    const origin = value.trim().replace(/\/+$/, "");
    if (!origin) return "";
    return /^https?:\/\//i.test(origin) ? origin : `https://${origin}`;
  })
  .filter(Boolean);

app.use(
  cors({
    origin: allowedOrigins?.length
      ? allowedOrigins
      : process.env.NODE_ENV === "production"
        ? false
        : true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"]
  })
);

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

app.use(express.json({ limit: "1mb" }));

const requestBuckets = new Map<string, { started: number; count: number }>();
function rateLimit(name: string, limit: number, windowMs: number) {
  return (req: any, res: any, next: any) => {
    const now = Date.now();
    const key = `${name}:${req.ip || req.socket?.remoteAddress || "unknown"}`;
    let bucket = requestBuckets.get(key);
    if (!bucket || now - bucket.started >= windowMs) {
      bucket = { started: now, count: 0 };
      requestBuckets.set(key, bucket);
    }
    if (bucket.count >= limit) {
      res.setHeader(
        "Retry-After",
        String(Math.max(1, Math.ceil((windowMs - (now - bucket.started)) / 1000)))
      );
      return res.status(429).json({ error: "Too many requests. Please try again shortly." });
    }
    bucket.count++;
    if (requestBuckets.size > 5000) {
      for (const [k, v] of requestBuckets) {
        if (now - v.started >= windowMs) requestBuckets.delete(k);
      }
    }
    next();
  };
}

if (process.env.NODE_ENV === "production" && !process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET must be configured in production");
}
if (process.env.NODE_ENV === "production" && (process.env.JWT_SECRET || "").length < 16) {
  throw new Error("JWT_SECRET must be at least 16 characters in production");
}
const secret = process.env.JWT_SECRET || "development-only-change-this-secret";

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const profileSchema = z.object({
  diet: z.enum(["veg", "nonveg", "jain", "eggetarian"]),
  allergens: z.array(z.string().max(60)).default([]),
  city: z.string().min(1).max(80),
  budget: z.number().positive().max(100000),
  address: z.string().max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional()
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1)
});

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  profile: profileSchema
});

function createToken(id: string) {
  return jwt.sign({ sub: id }, secret, { expiresIn: "7d" });
}

async function auth(req: any, res: any, next: any) {
  try {
    const raw = String(req.headers.authorization || "");
    const bearer = raw.replace(/^Bearer\s+/i, "").trim();
    if (!bearer || bearer === raw) throw new Error("Missing bearer token");
    const payload: any = jwt.verify(bearer, secret);
    const user = await User.findById(payload.sub);
    if (!user) throw new Error("User not found");
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: "Invalid or missing bearer token" });
  }
}

app.get("/health", (_req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    ok: dbReady,
    service: "twiggy-genie-api",
    db: dbReady ? "connected" : "disconnected"
  });
});

app.post("/api/eval/token", rateLimit("eval-token", 60, 60_000), async (req, res) => {
  try {
    const profile = profileSchema.parse(req.body);
    const user = await User.create({ profile });
    res.json({ token: createToken(String(user._id)), profile: user.profile });
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

app.post("/api/auth/signup", rateLimit("auth-signup", 10, 60_000), async (req, res) => {
  try {
    const parsed = signupSchema.parse(req.body);
    const email = parsed.email.toLowerCase().trim();
    const user = await User.create({
      email,
      passwordHash: await bcrypt.hash(parsed.password, 12),
      profile: parsed.profile
    });
    res.status(201).json({ token: createToken(String(user._id)), profile: user.profile, email });
  } catch (e: any) {
    if (e?.code === 11000) {
      return res.status(409).json({ error: "An account with this email already exists" });
    }
    res.status(400).json({ error: e.message });
  }
});

app.post("/api/auth/login", rateLimit("auth-login", 10, 60_000), async (req, res) => {
  try {
    const parsed = loginSchema.parse(req.body);
    const email = parsed.email.toLowerCase().trim();
    const user = await User.findOne({ email });
    if (!user || !user.passwordHash || !(await bcrypt.compare(parsed.password, user.passwordHash))) {
      return res.status(401).json({ error: "Invalid email or password" });
    }
    res.json({ token: createToken(String(user._id)), profile: user.profile, email });
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

app.get("/api/profile", auth, (req: any, res) => res.json(req.user.profile));

app.put("/api/profile", auth, async (req: any, res) => {
  try {
    req.user.profile = profileSchema.parse(req.body);
    await req.user.save();
    res.json(req.user.profile);
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

app.get("/api/restaurants", auth, async (req: any, res: any) => {
  try {
    const query: any = { available: { $ne: false }, is_open: true };
    const city = String(req.query.city || req.user.profile.city).trim();
    if (city) query.city = new RegExp(`^${escapeRegex(city)}$`, "i");
    if (req.query.cuisine) {
      query.cuisine = new RegExp(escapeRegex(String(req.query.cuisine).trim()), "i");
    }
    const text = String(req.query.q || req.query.search || "").trim();
    if (text) {
      const rx = new RegExp(escapeRegex(text), "i");
      query.$or = [{ name: rx }, { cuisine: rx }, { description: rx }];
    }

    const minRating = parseOptionalFiniteNumber(req.query.minRating ?? req.query.rating, "minRating");
    if (minRating !== undefined && minRating > 0) query.rating = { $gte: minRating };

    const maxEta = parseOptionalFiniteNumber(req.query.maxEta, "maxEta");
    const requestedBudget = parseOptionalFiniteNumber(req.query.maxPrice ?? req.query.budget, "budget");
    const budget =
      requestedBudget !== undefined
        ? Math.min(requestedBudget, req.user.profile.budget)
        : req.user.profile.budget;

    const restaurants: any[] = await Restaurant.find(query).limit(200);
    if (!restaurants.length) return res.json([]);

    const restaurantIds = restaurants.map((r) => String(r._id));
    const allDishes: any[] = await Dish.find({
      $or: [{ restaurant_id: { $in: restaurantIds } }, { restaurantId: { $in: restaurantIds } }]
    });

    const dishesByRestaurant = new Map<string, any[]>();
    for (const dish of allDishes) {
      const rid = String(dish.restaurant_id || dish.restaurantId);
      const list = dishesByRestaurant.get(rid) || [];
      list.push(dish);
      dishesByRestaurant.set(rid, list);
    }

    const results: any[] = [];
    for (const restaurant of restaurants) {
      const dishes = dishesByRestaurant.get(String(restaurant._id)) || [];
      const safe = dishes.filter(
        (d) =>
          isSafeDish(d, req.user.profile) &&
          d.price + Math.round(d.price * 0.05) <= budget &&
          (req.query.vegetarian !== "true" || d.veg_type === "veg") &&
          (req.query.jain !== "true" || d.jain_friendly === true)
      );
      if (!safe.length) continue;

      const travel = travelMinutes(restaurant, req.user.profile);
      const eta = Math.min(...safe.map((d) => (d.prep_minutes || d.preparationMinutes || 0) + travel));
      if (maxEta !== undefined && eta > maxEta) continue;

      const value = restaurant.toObject();
      value.deliveryEtaMinutes = eta;
      value.safeDishCount = safe.length;
      results.push(value);
    }

    res.json(results);
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

app.get("/api/restaurants/:id/menu", auth, async (req: any, res: any) => {
  try {
    const rest: any = await Restaurant.findById(req.params.id);
    if (!rest) return res.status(404).json({ error: "Restaurant not found" });

    const q: any = {
      $or: [{ restaurant_id: req.params.id }, { restaurantId: req.params.id }],
      available: { $ne: false }
    };

    const maxPrice = parseOptionalFiniteNumber(req.query.maxPrice, "maxPrice");
    if (maxPrice !== undefined) q.price = { $lte: maxPrice };
    if (req.query.vegetarian === "true") q.veg_type = "veg";
    if (req.query.jain === "true") q.jain_friendly = true;

    const spiceLevel = parseOptionalFiniteNumber(req.query.spiceLevel, "spiceLevel");
    const minSpice = parseOptionalFiniteNumber(req.query.minSpice, "minSpice");
    const maxSpice = parseOptionalFiniteNumber(req.query.maxSpice, "maxSpice");
    if (spiceLevel !== undefined) q.spice_level = spiceLevel;
    else if (minSpice !== undefined || maxSpice !== undefined) {
      q.spice_level = {
        ...(minSpice !== undefined ? { $gte: minSpice } : {}),
        ...(maxSpice !== undefined ? { $lte: maxSpice } : {})
      };
    }

    const items: any[] = await Dish.find(q);
    const blocked = String(req.query.excludeAllergens || "")
      .split(",")
      .map((x: string) => normalizeAllergen(x))
      .filter(Boolean);

    const travel = travelMinutes(rest, req.user.profile);
    const restaurantOpen = Boolean(rest.available !== false && (rest.is_open ?? rest.isOpen));

    res.json(
      items
        .filter(
          (d) =>
            isSafeDish(d, req.user.profile) &&
            (!blocked.length ||
              (Array.isArray(d.allergens) &&
                !d.allergens.some((a: string) => blocked.includes(normalizeAllergen(a)))))
        )
        .map((d) => ({
          ...d.toObject(),
          restaurantName: rest.name,
          restaurantOpen,
          deliveryEtaMinutes: (d.prep_minutes || d.preparationMinutes || 0) + travel
        }))
    );
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

app.get("/api/dishes", auth, async (req: any, res: any) => {
  try {
    const clauses: any[] = [{ available: { $ne: false } }];
    const text = String(req.query.q || req.query.search || "").trim();
    if (text) {
      clauses.push({ name: new RegExp(escapeRegex(text), "i") });
    }
    if (req.query.restaurantId) {
      const rid = String(req.query.restaurantId);
      clauses.push({ $or: [{ restaurant_id: rid }, { restaurantId: rid }] });
    }

    const minPrice = parseOptionalFiniteNumber(req.query.minPrice, "minPrice");
    const maxPrice = parseOptionalFiniteNumber(req.query.maxPrice, "maxPrice");
    if (minPrice !== undefined || maxPrice !== undefined) {
      clauses.push({
        price: {
          ...(minPrice !== undefined ? { $gte: minPrice } : {}),
          ...(maxPrice !== undefined ? { $lte: maxPrice } : {})
        }
      });
    }

    if (req.query.vegetarian === "true") clauses.push({ veg_type: "veg" });
    if (req.query.jain === "true") clauses.push({ jain_friendly: true });

    const spiceLevel = parseOptionalFiniteNumber(req.query.spiceLevel, "spiceLevel");
    const minSpice = parseOptionalFiniteNumber(req.query.minSpice, "minSpice");
    const maxSpice = parseOptionalFiniteNumber(req.query.maxSpice, "maxSpice");
    if (spiceLevel !== undefined) clauses.push({ spice_level: spiceLevel });
    if (minSpice !== undefined) clauses.push({ spice_level: { $gte: minSpice } });
    if (maxSpice !== undefined) clauses.push({ spice_level: { $lte: maxSpice } });

    const maxEta = parseOptionalFiniteNumber(req.query.maxEta, "maxEta");

    const restaurantQuery: any = { available: { $ne: false }, is_open: true };
    if (req.query.city) {
      restaurantQuery.city = new RegExp(`^${escapeRegex(String(req.query.city).trim())}$`, "i");
    }
    if (req.query.cuisine) {
      restaurantQuery.cuisine = new RegExp(escapeRegex(String(req.query.cuisine).trim()), "i");
    }
    const openRestaurants: any[] = await Restaurant.find(restaurantQuery);
    const restaurantMap = new Map(openRestaurants.map((r) => [String(r._id), r]));
    if (req.query.city || req.query.cuisine) {
      const ids = Array.from(restaurantMap.keys());
      clauses.push({ $or: [{ restaurant_id: { $in: ids } }, { restaurantId: { $in: ids } }] });
    }

    const rows: any[] = await Dish.find({ $and: clauses }).limit(300);
    const explicit = String(req.query.excludeAllergens || "")
      .split(",")
      .map((x: string) => normalizeAllergen(x))
      .filter(Boolean);

    const result: any[] = [];
    for (const dish of rows) {
      if (!isSafeDish(dish, req.user.profile)) continue;
      if (
        explicit.length &&
        dish.allergens.some((a: string) => explicit.includes(normalizeAllergen(a)))
      ) {
        continue;
      }
      const rid = String(dish.restaurant_id || dish.restaurantId);
      const restaurant: any = restaurantMap.get(rid);
      if (!restaurant) continue;
      const eta = (dish.prep_minutes || dish.preparationMinutes || 0) + travelMinutes(restaurant, req.user.profile);
      if (maxEta !== undefined && eta > maxEta) continue;
      result.push({ ...dish.toObject(), restaurantName: restaurant.name, deliveryEtaMinutes: eta });
    }
    res.json(result);
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

app.get("/api/dishes/:id", auth, async (req: any, res: any) => {
  try {
    const dish: any = await Dish.findById(req.params.id);
    if (!dish) return res.status(404).json({ error: "Dish not found" });

    const rid = String(dish.restaurant_id || dish.restaurantId);
    const restaurant: any = await Restaurant.findById(rid);
    let safeForProfile = true;
    let safetyNote = "Matches your dietary and allergen preferences.";
    try {
      assertSafeDish(dish, req.user.profile);
    } catch (error: any) {
      safeForProfile = false;
      safetyNote = error.message;
    }

    const restaurantOpen = Boolean(restaurant && restaurant.available !== false && (restaurant.is_open ?? restaurant.isOpen));
    const eta = restaurant
      ? (dish.prep_minutes || dish.preparationMinutes || 0) + travelMinutes(restaurant, req.user.profile)
      : undefined;

    res.json({
      ...dish.toObject(),
      allergensKnown: Array.isArray(dish.allergens),
      safeForProfile,
      safetyNote,
      restaurantName: restaurant?.name,
      restaurantOpen,
      deliveryEtaMinutes: eta,
      restaurant: restaurant
        ? {
            _id: restaurant._id,
            name: restaurant.name,
            city: restaurant.city,
            cuisine: restaurant.cuisine,
            rating: restaurant.rating,
            is_open: restaurantOpen,
            open_hours: restaurant.open_hours
          }
        : null
    });
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

app.get("/api/cart", auth, async (req: any, res) => {
  try {
    const x = await cartSummary(String(req.user._id), req.user.profile);
    res.json({
      restaurantId: x.restaurantId,
      items: x.lines,
      subtotal: x.subtotal,
      charges: x.charges,
      total: x.total,
      etaMinutes: x.etaMinutes
    });
  } catch (e: any) {
    if (e.message === "Cart is empty") return res.json({ items: [], subtotal: 0, charges: 0, total: 0 });
    res.status(400).json({ error: e.message });
  }
});

app.post("/api/cart/items", auth, async (req: any, res) => {
  try {
    const id = z.string().min(1).parse(req.body.dishId);
    const quantity = z.number().int().min(1).max(20).default(1).parse(req.body.quantity ?? 1);
    const dish: any = await Dish.findById(id);
    if (!dish) return res.status(404).json({ error: "Dish not found" });
    const summary = await addSafeDishToCart(req.user, dish, quantity);
    res.json({
      ok: true,
      restaurantId: summary.restaurantId,
      items: summary.lines,
      subtotal: summary.subtotal,
      charges: summary.charges,
      total: summary.total,
      etaMinutes: summary.etaMinutes
    });
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

app.delete("/api/cart/items/:id", auth, async (req: any, res) => {
  const cart = await Cart.findOne({ userId: req.user._id });
  if (cart) {
    cart.items = cart.items.filter((x: any) => x.dishId !== req.params.id) as any;
    await cart.save();
  }
  try {
    const summary = await cartSummary(String(req.user._id), req.user.profile);
    res.json({
      ok: true,
      restaurantId: summary.restaurantId,
      items: summary.lines,
      subtotal: summary.subtotal,
      charges: summary.charges,
      total: summary.total,
      etaMinutes: summary.etaMinutes
    });
  } catch {
    res.json({ ok: true, items: [], subtotal: 0, charges: 0, total: 0 });
  }
});

app.patch("/api/cart/items/:id", auth, async (req: any, res: any) => {
  try {
    const quantity = z.number().int().min(1).max(20).parse(req.body.quantity);
    const cart: any = await Cart.findOne({ userId: req.user._id });
    if (!cart) return res.status(404).json({ error: "Cart is empty" });
    const item = cart.items.find((x: any) => x.dishId === req.params.id);
    if (!item) return res.status(404).json({ error: "Cart item not found" });
    const old = item.quantity;
    item.quantity = quantity;
    await cart.save();
    try {
      const summary = await cartSummary(String(req.user._id), req.user.profile);
      if (summary.total > req.user.profile.budget) {
        throw new Error("Cart exceeds your profile budget");
      }
      res.json({
        ok: true,
        restaurantId: summary.restaurantId,
        items: summary.lines,
        subtotal: summary.subtotal,
        charges: summary.charges,
        total: summary.total,
        etaMinutes: summary.etaMinutes
      });
    } catch (e) {
      item.quantity = old;
      await cart.save();
      throw e;
    }
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

async function preview(user: any) {
  const x = await cartSummary(String(user._id), user.profile);
  if (x.total > user.profile.budget) throw new Error("Cart exceeds your profile budget");
  const id = crypto.randomUUID();
  await Confirmation.create({
    id,
    userId: user._id,
    cartHash: x.hash,
    total: x.total,
    expiresAt: new Date(Date.now() + Number(process.env.CONFIRMATION_TTL_MS || 300000))
  });
  return {
    confirmationId: id,
    restaurantId: x.restaurantId,
    restaurantName: x.restaurantName,
    items: x.lines,
    subtotal: x.subtotal,
    charges: x.charges,
    total: x.total,
    etaMinutes: x.etaMinutes
  };
}

app.post("/api/orders/preview", auth, async (req: any, res) => {
  try {
    res.json(await preview(req.user));
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

async function place(user: any, id: string, highValueConfirmed = false) {
  return placeConfirmedOrder(user, id, highValueConfirmed);
}

app.post("/api/orders", auth, async (req: any, res) => {
  try {
    const confirmationId = z.string().min(1).parse(req.body.confirmationId);
    const order = await place(req.user, confirmationId, req.body.highValueConfirmed === true);
    res.status(201).json(order);
  } catch (e: any) {
    const isDuplicateOrConflict = /already used|expired|changed after preview/i.test(e.message || "");
    res.status(isDuplicateOrConflict ? 409 : 400).json({ error: e.message });
  }
});

app.get("/api/orders", auth, async (req: any, res) => {
  res.json(await Order.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(30));
});

app.get("/api/orders/:id", auth, async (req: any, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ error: "Order not found" });
  }
  const order = await Order.findOne({ _id: req.params.id, userId: req.user._id });
  if (!order) return res.status(404).json({ error: "Order not found" });
  res.json(order);
});

app.post("/api/orders/:id/cancel", auth, async (req: any, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ error: "Order not found" });
  }
  const order: any = await Order.findOne({ _id: req.params.id, userId: req.user._id });
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (!["PLACED", "ACCEPTED"].includes(order.status)) {
    return res.status(409).json({ error: "Order can no longer be cancelled" });
  }
  order.status = "CANCELLED";
  await order.save();
  res.json(order);
});

app.get("/api/orders/:id/events", auth, async (req: any, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.sendStatus(404);
  }
  const order = await Order.findOne({ _id: req.params.id, userId: req.user._id });
  if (!order) return res.sendStatus(404);

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  let closed = false;
  const send = async () => {
    if (closed) return;
    try {
      const cur: any = await Order.findById(order._id);
      if (cur && !closed) {
        res.write(`data: ${JSON.stringify({ status: cur.status, updatedAt: cur.updatedAt })}\n\n`);
        if (["DELIVERED", "CANCELLED"].includes(cur.status)) {
          closed = true;
          clearInterval(timer);
          res.end();
        }
      }
    } catch {
      // ignore transient poll error until next tick
    }
  };
  const timer = setInterval(() => void send(), 3000);
  void send();
  req.on("close", () => {
    closed = true;
    clearInterval(timer);
  });
});

app.use("/api/agent/chat", rateLimit("agent-chat", 30, 60_000));
installAgentRoute(app, auth);

app.use((err: any, _req: any, res: any, _next: any) => {
  if (err?.name === "CastError") {
    return res.status(400).json({ error: "Invalid identifier format" });
  }
  if (err?.name === "ValidationError") {
    return res.status(400).json({ error: err.message });
  }
  console.error("request_error", err?.message);
  res.status(500).json({ error: "Internal server error" });
});

const steps = ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
let simulatorTimer: NodeJS.Timeout | undefined;

function startSimulator() {
  const intervalMs = Math.max(3000, Number(process.env.SIMULATOR_INTERVAL_MS || 15000));
  simulatorTimer = setInterval(async () => {
    if (mongoose.connection.readyState !== 1) return;
    try {
      const ms = Number(process.env.SIMULATOR_INTERVAL_MS || 15000);
      for (const status of steps) {
        const previous = steps[steps.indexOf(status) - 1] || "PLACED";
        const order: any = await Order.findOneAndUpdate(
          { status: previous, updatedAt: { $lte: new Date(Date.now() - ms) } },
          { $set: { status, updatedAt: new Date() } },
          { returnDocument: "after" }
        );
        if (order) break;
      }
    } catch (e: any) {
      console.error("simulator_error", e?.message || e);
    }
  }, intervalMs);
}

async function main() {
  const mongoUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/twiggy_genie";
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10000 });
  const seedResult = await seedDatabase({ onlyIfEmpty: true });
  if (seedResult.skipped) {
    console.log(`Dataset ready (${seedResult.restaurants} restaurants, ${seedResult.dishes} dishes).`);
  }
  startSimulator();

  const port = Number(process.env.PORT || 3000);
  const server = app.listen(port, "0.0.0.0", () => {
    console.log(`Twiggy API listening on ${port}`);
  });

  const shutdown = async () => {
    if (simulatorTimer) clearInterval(simulatorTimer);
    server.close();
    await mongoose.disconnect().catch(() => {});
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

if (process.env.NODE_ENV !== "test") {
  main().catch((error) => {
    console.error("startup_error", error?.message || error);
    process.exit(1);
  });
}

export { app, preview, place };
