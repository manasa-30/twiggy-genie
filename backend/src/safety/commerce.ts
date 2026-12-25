import crypto from "node:crypto";
import { Cart, Dish, Restaurant } from "../models/index.js";
export function assertSafeDish(dish:any, profile:any) {
  const veg=dish.veg_type?dish.veg_type==="veg":dish.vegetarian===true;
  const jain=dish.jain_friendly??dish.jainFriendly;
  if (dish.available===false) throw new Error(`${dish.name} is unavailable`);
  if (profile.diet === "veg" && !veg) throw new Error("Dietary restriction: vegetarian dishes only");
  if (profile.diet === "jain" && jain !== true) throw new Error("Dietary restriction: Jain-compatible dishes only");
  if (profile.diet === "eggetarian" && dish.veg_type==="nonveg") throw new Error("Dietary restriction violated");
  if (!Array.isArray(dish.allergens)) throw new Error(`Allergen information for ${dish.name} is unknown`);
  const norm=(v:string)=>v.toLowerCase().trim().replace(/s$/,"" ); const found=dish.allergens.filter((a:string)=>(profile.allergens||[]).some((b:string)=>norm(a)===norm(b)));
  if (found.length) throw new Error(`Allergen restriction: ${found.join(", ")}`);
}
export async function cartSummary(userId:string,profile:any) {
 const cart=await Cart.findOne({userId}); if(!cart||!cart.items.length) throw new Error("Cart is empty");
 const lines:any[]=[]; let prep=0; let restaurantId="";
 for(const item of cart.items){const dish:any=await Dish.findById(item.dishId); if(!dish)throw new Error("Dish no longer exists"); assertSafeDish(dish,profile); const rid=String(dish.restaurant_id||dish.restaurantId); if(restaurantId&&restaurantId!==rid)throw new Error("A cart can contain dishes from one restaurant only"); restaurantId=rid; const rest:any=await Restaurant.findById(rid); if(!rest||rest.available===false||!(rest.is_open??rest.isOpen))throw new Error("Restaurant is closed or unavailable"); prep=Math.max(prep,dish.prep_minutes||dish.preparationMinutes||0); lines.push({dishId:dish._id,name:dish.name,price:dish.price,quantity:item.quantity,restaurantName:rest.name}); }
 const subtotal=lines.reduce((s,x)=>s+x.price*x.quantity,0), charges=subtotal?Math.max(0,Math.round(subtotal*.05)):0,total=subtotal+charges;
 const user:any=await (await import("../models/index.js")).User.findById(userId);const rest:any=await Restaurant.findById(restaurantId);const travel=travelMinutes(rest,user?.profile);const hash=crypto.createHash("sha256").update(JSON.stringify(lines.map(x=>[String(x.dishId),x.quantity,x.price]))).digest("hex");return {cart,lines,subtotal,charges,total,etaMinutes:prep+travel,hash,restaurantId};
}


export function travelMinutes(restaurant:any,profile:any){const centers:Record<string,[number,number]>={bengaluru:[12.9716,77.5946],mumbai:[19.076,72.8777],delhi:[28.6139,77.209],hyderabad:[17.385,78.4867],chennai:[13.0827,80.2707],pune:[18.5204,73.8567]};const center=centers[String(profile?.city||"").toLowerCase()];const lat=profile?.lat??center?.[0],lng=profile?.lng??center?.[1];if(lat==null||lng==null||restaurant?.lat==null||restaurant?.lng==null)return 25;const rad=(n:number)=>n*Math.PI/180;const dlat=rad(lat-restaurant.lat),dlng=rad(lng-restaurant.lng);const a=Math.sin(dlat/2)**2+Math.cos(rad(restaurant.lat))*Math.cos(rad(lat))*Math.sin(dlng/2)**2;const km=6371*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));return Math.ceil(km/20*60+5);}
export async function addSafeDishToCart(user:any,dish:any,quantity:number){assertSafeDish(dish,user.profile);const restaurant:any=await Restaurant.findById(dish.restaurant_id||dish.restaurantId);if(!restaurant||restaurant.available===false||!(restaurant.is_open??restaurant.isOpen))throw new Error("Restaurant is closed or unavailable");const cart:any=await Cart.findOne({userId:user._id})||new Cart({userId:user._id,items:[]});const before=cart.items.map((i:any)=>({dishId:i.dishId,quantity:i.quantity}));const existing=cart.items.find((i:any)=>i.dishId===dish._id);if(existing)existing.quantity+=quantity;else cart.items.push({dishId:dish._id,quantity});cart.updatedAt=new Date();await cart.save();try{const summary=await cartSummary(String(user._id),user.profile);if(summary.total>user.profile.budget)throw new Error("Cart exceeds your profile budget");return summary;}catch(e){cart.items=before as any;await cart.save();throw e;}}
export function isSafeDish(dish:any,profile:any){try{assertSafeDish(dish,profile);return true;}catch{return false;}}
export function normalizeAllergen(value:string){return value.toLowerCase().replace(/_/g," ").trim().replace(/s$/i,"");}
