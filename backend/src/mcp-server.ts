import "./config.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";
import cors from "cors";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { z } from "zod";
import { User, Restaurant, Dish, Cart, Order, Confirmation } from "./models/index.js";
import {
  cartSummary,
  travelMinutes,
  addSafeDishToCart,
  isSafeDish,
  placeConfirmedOrder
} from "./safety/commerce.js";

if (process.env.NODE_ENV === "production" && !process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET must be configured in production");
}
if (process.env.NODE_ENV === "production" && (process.env.JWT_SECRET || "").length < 16) {
  throw new Error("JWT_SECRET must be at least 16 characters in production");
}
const jwtSecret = process.env.JWT_SECRET || "development-only-change-this-secret";

const app = express();
app.set("trust proxy", 1);

app.use(
  cors({
    origin: true,
    methods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Accept", "MCP-Protocol-Version", "Mcp-Session-Id"],
    exposedHeaders: ["Mcp-Session-Id"]
  })
);

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

app.use(express.json({ limit: "1mb" }));

const mcpRateBuckets = new Map<string, { started: number; count: number }>();
app.use("/mcp", (req: any, res: any, next: any) => {
  const now = Date.now();
  const key = String(req.ip || req.socket?.remoteAddress || "unknown");
  let bucket = mcpRateBuckets.get(key);
  if (!bucket || now - bucket.started >= 60_000) {
    bucket = { started: now, count: 0 };
    mcpRateBuckets.set(key, bucket);
  }
  if (bucket.count >= 300) {
    res.setHeader(
      "Retry-After",
      String(Math.max(1, Math.ceil((60_000 - (now - bucket.started)) / 1000)))
    );
    return res.status(429).json({ error: "Too many MCP requests. Please try again shortly." });
  }
  bucket.count++;
  if (mcpRateBuckets.size > 5000) {
    for (const [k, v] of mcpRateBuckets) {
      if (now - v.started >= 60_000) mcpRateBuckets.delete(k);
    }
  }
  next();
});

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const restaurantOutput = z
  .object({
    _id: z.string(),
    name: z.string(),
    city: z.string().nullable().optional(),
    cuisine: z.string().nullable().optional(),
    rating: z.number().nullable().optional(),
    deliveryEtaMinutes: z.number().optional()
  })
  .passthrough();

const dishOutput = z
  .object({
    _id: z.string(),
    name: z.string(),
    price: z.number(),
    restaurant_id: z.string().nullable().optional(),
    restaurantId: z.string().nullable().optional(),
    veg_type: z.string().nullable().optional(),
    jain_friendly: z.boolean().nullable().optional(),
    spice_level: z.number().nullable().optional(),
    allergens: z.array(z.string()),
    prep_minutes: z.number().nullable().optional(),
    rating: z.number().nullable().optional()
  })
  .passthrough();

const cartLineOutput = z
  .object({
    dishId: z.string(),
    name: z.string(),
    price: z.number(),
    quantity: z.number().int(),
    restaurantName: z.string()
  })
  .passthrough();

const cartOutput = z.object({
  items: z.array(cartLineOutput),
  subtotal: z.number(),
  charges: z.number(),
  total: z.number(),
  etaMinutes: z.number().optional()
});

const orderOutput = z
  .object({
    _id: z.string(),
    userId: z.string(),
    items: z.array(cartLineOutput),
    subtotal: z.number(),
    charges: z.number(),
    total: z.number(),
    status: z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]),
    etaMinutes: z.number(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional()
  })
  .passthrough();

const searchOutputSchema = { result: z.array(restaurantOutput) };
const menuOutputSchema = { result: z.array(dishOutput) };
const addOutputSchema = {
  result: z.object({
    status: z.enum(["added", "removed"]),
    dishId: z.string(),
    cartTotal: z.number().optional()
  })
};
const cartOutputSchema = { result: cartOutput };
const previewOutputSchema = {
  result: cartOutput.extend({ confirmationId: z.string(), restaurantId: z.string() })
};
const orderOutputSchema = { result: orderOutput };
const ordersOutputSchema = { result: z.array(orderOutput) };

const toolResult = (result: any) => {
  const safe = JSON.parse(JSON.stringify(result));
  return {
    structuredContent: { result: safe },
    content: [{ type: "text" as const, text: JSON.stringify(safe) }]
  };
};

class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}

async function getUser(req: any) {
  const raw = String(req.headers.authorization || "");
  const auth = raw.replace(/^Bearer\s+/i, "").trim();
  if (!auth || auth === raw) throw new AuthError("Bearer token required");
  let payload: any;
  try {
    payload = jwt.verify(auth, jwtSecret);
  } catch {
    throw new AuthError("Invalid or expired bearer token");
  }
  const user = await User.findById(payload.sub);
  if (!user) throw new AuthError("Unknown user");
  return user;
}

function buildServer(user: any) {
  const server = new McpServer({ name: "twiggy-genie", version: "1.0.0" });

  server.registerTool(
    "search_restaurants",
    {
      description:
        "Search open restaurants with profile-safe dishes that meet city, cuisine, rating, budget, diet and ETA filters.",
      inputSchema: {
        city: z.string().optional(),
        cuisine: z.string().optional(),
        q: z.string().optional(),
        budget: z.number().positive().optional(),
        rating: z.number().min(0).max(5).optional(),
        min_rating: z.number().min(0).max(5).optional(),
        vegetarian: z.boolean().optional(),
        etaMinutes: z.number().positive().optional(),
        max_eta_minutes: z.number().positive().optional()
      },
      outputSchema: searchOutputSchema
    },
    async (args: any) => {
      const query: any = {
        city: new RegExp(`^${escapeRegex(String(args.city || user.profile.city).trim())}$`, "i"),
        available: { $ne: false },
        is_open: true
      };
      if (args.cuisine) query.cuisine = new RegExp(escapeRegex(String(args.cuisine).trim()), "i");
      if (args.q) {
        const rx = new RegExp(escapeRegex(String(args.q).trim()), "i");
        query.$or = [{ name: rx }, { cuisine: rx }, { description: rx }];
      }
      const rating = Number(args.rating ?? args.min_rating ?? 0);
      if (rating > 0) query.rating = { $gte: rating };

      const restaurants: any[] = await Restaurant.find(query).limit(100);
      if (!restaurants.length) return toolResult([]);

      const ids = restaurants.map((r) => String(r._id));
      const allDishes: any[] = await Dish.find({
        $or: [{ restaurant_id: { $in: ids } }, { restaurantId: { $in: ids } }]
      });
      const dishesByRestaurant = new Map<string, any[]>();
      for (const d of allDishes) {
        const rid = String(d.restaurant_id || d.restaurantId);
        const list = dishesByRestaurant.get(rid) || [];
        list.push(d);
        dishesByRestaurant.set(rid, list);
      }

      const budget = Math.min(Number(args.budget || user.profile.budget), user.profile.budget);
      const maxEta = Number(args.etaMinutes || args.max_eta_minutes || 0);
      const result: any[] = [];

      for (const restaurant of restaurants) {
        const dishes = dishesByRestaurant.get(String(restaurant._id)) || [];
        const safe = dishes.filter(
          (d) =>
            isSafeDish(d, user.profile) &&
            d.price + Math.round(d.price * 0.05) <= budget &&
            (!args.vegetarian || d.veg_type === "veg")
        );
        if (!safe.length) continue;
        const travel = travelMinutes(restaurant, user.profile);
        const eta = Math.min(...safe.map((d) => (d.prep_minutes || d.preparationMinutes || 0) + travel));
        if (maxEta && eta > maxEta) continue;
        const item = restaurant.toObject();
        item.deliveryEtaMinutes = eta;
        item.safeDishCount = safe.length;
        result.push(item);
      }
      return toolResult(result);
    }
  );

  server.registerTool(
    "get_menu",
    {
      description: "Get structured, profile-safe menu dishes for a restaurant.",
      inputSchema: { restaurant_id: z.string() },
      outputSchema: menuOutputSchema
    },
    async ({ restaurant_id }: any) => {
      const restaurant: any = await Restaurant.findById(restaurant_id);
      if (!restaurant) throw new Error("Restaurant not found");
      const travel = travelMinutes(restaurant, user.profile);
      const dishes: any[] = await Dish.find({ $or: [{ restaurant_id }, { restaurantId: restaurant_id }] });
      return toolResult(
        dishes
          .filter((d) => isSafeDish(d, user.profile))
          .map((d) => ({
            ...d.toObject(),
            restaurantName: restaurant.name,
            deliveryEtaMinutes: (d.prep_minutes || d.preparationMinutes || 0) + travel
          }))
      );
    }
  );

  server.registerTool(
    "add_to_cart",
    {
      description: "Add a safe dish or remove it from the authenticated user's cart.",
      inputSchema: {
        dish_id: z.string(),
        quantity: z.number().int().min(1).max(20).optional(),
        remove: z.boolean().optional()
      },
      outputSchema: addOutputSchema
    },
    async ({ dish_id, quantity, remove }: any) => {
      if (remove) {
        const cart: any = await Cart.findOne({ userId: user._id });
        if (cart) {
          cart.items = cart.items.filter((item: any) => item.dishId !== dish_id) as any;
          await cart.save();
        }
        return toolResult({ status: "removed", dishId: dish_id });
      }
      const dish = await Dish.findById(dish_id);
      if (!dish) throw new Error("Dish not found");
      const summary = await addSafeDishToCart(user, dish, quantity || 1);
      return toolResult({ status: "added", dishId: dish_id, cartTotal: summary.total });
    }
  );

  server.registerTool(
    "view_cart",
    {
      description: "View cart contents and price breakdown.",
      inputSchema: {},
      outputSchema: cartOutputSchema
    },
    async () => {
      try {
        const x = await cartSummary(String(user._id), user.profile);
        return toolResult({
          items: x.lines,
          subtotal: x.subtotal,
          charges: x.charges,
          total: x.total,
          etaMinutes: x.etaMinutes
        });
      } catch (error: any) {
        if (error.message === "Cart is empty") {
          return toolResult({ items: [], subtotal: 0, charges: 0, total: 0, etaMinutes: 0 });
        }
        throw error;
      }
    }
  );

  server.registerTool(
    "preview_order",
    {
      description: "Validate the cart and create a five-minute, one-use confirmation ID without placing the order.",
      inputSchema: {},
      outputSchema: previewOutputSchema
    },
    async () => {
      const x = await cartSummary(String(user._id), user.profile);
      if (x.total > user.profile.budget) throw new Error("Cart exceeds profile budget");
      const confirmationId = crypto.randomUUID();
      await Confirmation.create({
        id: confirmationId,
        userId: user._id,
        cartHash: x.hash,
        total: x.total,
        expiresAt: new Date(Date.now() + Number(process.env.CONFIRMATION_TTL_MS || 300000))
      });
      return toolResult({
        confirmationId,
        restaurantId: x.restaurantId,
        restaurantName: x.restaurantName,
        items: x.lines,
        subtotal: x.subtotal,
        charges: x.charges,
        total: x.total,
        etaMinutes: x.etaMinutes
      });
    }
  );

  server.registerTool(
    "place_order",
    {
      description: "Place an order only with a valid, unexpired, unused preview confirmation ID.",
      inputSchema: {
        confirmation_id: z.string(),
        high_value_explicit_confirmation: z.boolean().optional()
      },
      outputSchema: orderOutputSchema
    },
    async ({ confirmation_id, high_value_explicit_confirmation }: any) => {
      const order: any = await placeConfirmedOrder(
        user,
        confirmation_id,
        high_value_explicit_confirmation === true
      );
      return toolResult(order.toObject());
    }
  );

  server.registerTool(
    "track_order",
    {
      description: "Track one or more orders belonging to the authenticated user.",
      inputSchema: { order_id: z.string().optional() },
      outputSchema: ordersOutputSchema
    },
    async ({ order_id }: any) => {
      const query: any = { userId: user._id };
      if (order_id) {
        if (!mongoose.isValidObjectId(order_id)) return toolResult([]);
        query._id = order_id;
      }
      const orders = await Order.find(query).sort({ createdAt: -1 }).limit(10);
      return toolResult(orders.map((order) => order.toObject()));
    }
  );

  server.registerTool(
    "cancel_order",
    {
      description: "Cancel an eligible order belonging to the authenticated user.",
      inputSchema: { order_id: z.string() },
      outputSchema: orderOutputSchema
    },
    async ({ order_id }: any) => {
      if (!mongoose.isValidObjectId(order_id)) throw new Error("Order not found");
      const order: any = await Order.findOne({ _id: order_id, userId: user._id });
      if (!order) throw new Error("Order not found");
      if (!["PLACED", "ACCEPTED"].includes(order.status)) {
        throw new Error("Order cannot be cancelled");
      }
      order.status = "CANCELLED";
      await order.save();
      return toolResult(order.toObject());
    }
  );

  return server;
}

app.post("/mcp", async (req: any, res: any) => {
  try {
    const user = await getUser(req);
    const server = buildServer(user);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close().catch(() => {});
      void server.close().catch(() => {});
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error: any) {
    if (res.headersSent) return;
    if (error instanceof AuthError) {
      return res.status(401).json({
        jsonrpc: "2.0",
        error: { code: -32001, message: error.message },
        id: req.body?.id ?? null
      });
    }
    console.error("mcp_request_error", error?.message || error);
    return res.status(500).json({
      jsonrpc: "2.0",
      error: { code: -32603, message: error?.message || "Internal MCP error" },
      id: req.body?.id ?? null
    });
  }
});

app.get("/mcp", (_req, res) => {
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed. Use POST /mcp for stateless Streamable HTTP requests." },
    id: null
  });
});

app.delete("/mcp", (_req, res) => {
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed on stateless MCP server." },
    id: null
  });
});

app.get("/health", (_req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    ok: dbReady,
    service: "twiggy-genie-mcp",
    db: dbReady ? "connected" : "disconnected"
  });
});

app.use((err: any, _req: any, res: any, _next: any) => {
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({
      jsonrpc: "2.0",
      error: { code: -32700, message: "Invalid JSON payload" },
      id: null
    });
  }
  console.error("mcp_error", err?.message);
  res.status(500).json({ error: "Internal server error" });
});

async function main() {
  const mongoUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/twiggy_genie";
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10000 });
  const port = Number(
    process.env.NODE_ENV === "production"
      ? process.env.PORT || process.env.MCP_PORT || 3001
      : process.env.MCP_PORT || 3001
  );
  const httpServer = app.listen(port, "0.0.0.0", () => {
    console.log(`MCP server listening on ${port}`);
  });

  const shutdown = async () => {
    httpServer.close();
    await mongoose.disconnect().catch(() => {});
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

main().catch((error) => {
  console.error("mcp_startup_error", error?.message || error);
  process.exit(1);
});
