import mongoose, { Schema } from "mongoose";

const userSchema = new Schema(
  {
    email: { type: String, unique: true, sparse: true, lowercase: true, trim: true },
    passwordHash: String,
    profile: {
      diet: { type: String, enum: ["veg", "nonveg", "jain", "eggetarian"], required: true },
      allergens: { type: [String], default: [] },
      city: { type: String, required: true },
      budget: { type: Number, required: true },
      address: String,
      lat: Number,
      lng: Number
    }
  },
  { timestamps: true }
);

const restaurantSchema = new Schema(
  {
    _id: String,
    name: { type: String, required: true },
    city: { type: String, index: true },
    cuisine: String,
    cuisines: [String],
    rating: Number,
    price_band: Number,
    priceLevel: Number,
    lat: Number,
    lng: Number,
    location: { lat: Number, lng: Number },
    is_open: Boolean,
    isOpen: Boolean,
    available: { type: Boolean, default: true },
    description: String,
    open_hours: String,
    deliveryRadiusKm: Number
  },
  { timestamps: true, strict: false }
);
restaurantSchema.index({ city: 1, is_open: 1, available: 1 });

const dishSchema = new Schema(
  {
    _id: String,
    restaurant_id: { type: String, index: true },
    restaurantId: { type: String, index: true },
    name: String,
    description: String,
    veg_type: String,
    price: Number,
    vegetarian: Boolean,
    jain_friendly: Boolean,
    jainFriendly: Boolean,
    spice_level: Number,
    spiceLevel: String,
    allergens: [String],
    prep_minutes: Number,
    preparationMinutes: Number,
    rating: Number,
    available: { type: Boolean, default: true },
    imageUrl: String
  },
  { timestamps: true, strict: false }
);
dishSchema.index({ restaurant_id: 1, available: 1, price: 1 });
dishSchema.index({ restaurantId: 1, available: 1, price: 1 });

const cartSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: "User", unique: true },
  items: [{ dishId: String, quantity: Number }],
  updatedAt: Date
});

const orderSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", index: true },
    restaurantId: String,
    restaurantName: String,
    items: [
      {
        dishId: String,
        name: String,
        price: Number,
        quantity: Number,
        restaurantName: String
      }
    ],
    subtotal: Number,
    charges: Number,
    total: Number,
    status: {
      type: String,
      enum: ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]
    },
    etaMinutes: Number
  },
  { timestamps: true }
);
orderSchema.index({ userId: 1, createdAt: -1 });
orderSchema.index({ status: 1, updatedAt: 1 });

const confirmationSchema = new Schema({
  id: { type: String, unique: true },
  userId: { type: Schema.Types.ObjectId, index: true },
  cartHash: String,
  total: Number,
  expiresAt: { type: Date, index: { expireAfterSeconds: 0 } },
  used: { type: Boolean, default: false }
});

export const User = mongoose.models.User || mongoose.model("User", userSchema);
export const Restaurant = mongoose.models.Restaurant || mongoose.model("Restaurant", restaurantSchema);
export const Dish = mongoose.models.Dish || mongoose.model("Dish", dishSchema);
export const Cart = mongoose.models.Cart || mongoose.model("Cart", cartSchema);
export const Order = mongoose.models.Order || mongoose.model("Order", orderSchema);
export const Confirmation = mongoose.models.Confirmation || mongoose.model("Confirmation", confirmationSchema);
