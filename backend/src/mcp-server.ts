import "./config.js";
import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import {StreamableHTTPServerTransport} from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import {z} from "zod";
import {User,Restaurant,Dish,Cart,Order,Confirmation} from "./models/index.js";
import {cartSummary,travelMinutes,addSafeDishToCart,isSafeDish} from "./safety/commerce.js";

const app=express();
app.use(express.json());
const mcpRateBuckets=new Map<string,{started:number;count:number}>();
app.use("/mcp",(req:any,res:any,next:any)=>{const now=Date.now(),key=String(req.ip||req.socket?.remoteAddress||"unknown");let bucket=mcpRateBuckets.get(key);if(!bucket||now-bucket.started>=60_000){bucket={started:now,count:0};mcpRateBuckets.set(key,bucket);}if(bucket.count>=300){res.setHeader("Retry-After",String(Math.max(1,Math.ceil((60_000-(now-bucket.started))/1000))));return res.status(429).json({error:"Too many MCP requests. Please try again shortly."});}bucket.count++;next();});
const escapeRegex=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
const restaurantOutput=z.object({_id:z.string(),name:z.string(),city:z.string().nullable().optional(),cuisine:z.string().nullable().optional(),rating:z.number().nullable().optional(),deliveryEtaMinutes:z.number().optional()}).passthrough();
const dishOutput=z.object({_id:z.string(),name:z.string(),price:z.number(),restaurant_id:z.string().nullable().optional(),restaurantId:z.string().nullable().optional(),veg_type:z.string().nullable().optional(),jain_friendly:z.boolean().nullable().optional(),spice_level:z.number().nullable().optional(),allergens:z.array(z.string()),prep_minutes:z.number().nullable().optional(),rating:z.number().nullable().optional()}).passthrough();
const cartLineOutput=z.object({dishId:z.string(),name:z.string(),price:z.number(),quantity:z.number().int(),restaurantName:z.string()}).passthrough();
const cartOutput=z.object({items:z.array(cartLineOutput),subtotal:z.number(),charges:z.number(),total:z.number(),etaMinutes:z.number().optional()});
const orderOutput=z.object({_id:z.string(),userId:z.string(),items:z.array(cartLineOutput),subtotal:z.number(),charges:z.number(),total:z.number(),status:z.enum(["PLACED","ACCEPTED","PREPARING","OUT_FOR_DELIVERY","DELIVERED","CANCELLED"]),etaMinutes:z.number(),createdAt:z.string().optional(),updatedAt:z.string().optional()}).passthrough();
const searchOutputSchema={result:z.array(restaurantOutput)};
const menuOutputSchema={result:z.array(dishOutput)};
const addOutputSchema={result:z.object({status:z.enum(["added","removed"]),dishId:z.string(),cartTotal:z.number().optional()})};
const cartOutputSchema={result:cartOutput};
const previewOutputSchema={result:cartOutput.extend({confirmationId:z.string(),restaurantId:z.string()})};
const orderOutputSchema={result:orderOutput};
const ordersOutputSchema={result:z.array(orderOutput)};
const toolResult=(result:any)=>{const safe=JSON.parse(JSON.stringify(result));return {structuredContent:{result:safe},content:[{type:"text" as const,text:JSON.stringify(safe)}]};};
await mongoose.connect(process.env.MONGODB_URI||"mongodb://127.0.0.1:27017/twiggy_genie");
if(process.env.NODE_ENV==="production"&&!process.env.JWT_SECRET)throw new Error("JWT_SECRET must be configured in production");

async function getUser(req:any){
 const auth=(req.headers.authorization||"").replace(/^Bearer\s+/i,"");
 if(!auth)throw new Error("Bearer token required");
 const payload:any=jwt.verify(auth,process.env.JWT_SECRET||"development-only-change-this-secret");
 const user=await User.findById(payload.sub);if(!user)throw new Error("Unknown user");return user;
}
function build(user:any){
 const server=new McpServer({name:"twiggy-genie",version:"1.0.0"});
 server.registerTool("search_restaurants",{
  description:"Search open restaurants with profile-safe dishes that meet city, cuisine, rating, budget, diet and ETA filters.",
  inputSchema:{city:z.string().optional(),cuisine:z.string().optional(),budget:z.number().positive().optional(),rating:z.number().min(0).max(5).optional(),min_rating:z.number().min(0).max(5).optional(),vegetarian:z.boolean().optional(),etaMinutes:z.number().positive().optional(),max_eta_minutes:z.number().positive().optional()},
  outputSchema:searchOutputSchema
 },async(args:any)=>{
  const query:any={city:new RegExp(`^${escapeRegex(String(args.city||user.profile.city))}$`,"i"),available:{$ne:false},is_open:true};
  if(args.cuisine)query.cuisine=new RegExp(escapeRegex(String(args.cuisine)),"i");
  const rating=Number(args.rating||args.min_rating||0);if(rating)query.rating={$gte:rating};
  const restaurants=await Restaurant.find(query).limit(100),result:any[]=[];
  const budget=Math.min(Number(args.budget||user.profile.budget),user.profile.budget);
  const maxEta=Number(args.etaMinutes||args.max_eta_minutes||0);
  for(const restaurant of restaurants){
   const dishes=await Dish.find({$or:[{restaurant_id:restaurant._id},{restaurantId:restaurant._id}]});
   const safe=dishes.filter(d=>isSafeDish(d,user.profile)&&d.price+Math.round(d.price*.05)<=budget&&(!args.vegetarian||d.veg_type==="veg"));
   if(!safe.length)continue;
   const eta=Math.min(...safe.map(d=>(d.prep_minutes||d.preparationMinutes||0)+travelMinutes(restaurant,user.profile)));
   if(maxEta&&eta>maxEta)continue;
   const item=restaurant.toObject();item.deliveryEtaMinutes=eta;result.push(item);
  }
  return toolResult(result);
 });
 server.registerTool("get_menu",{description:"Get structured, profile-safe menu dishes for a restaurant.",inputSchema:{restaurant_id:z.string()},outputSchema:menuOutputSchema},async({restaurant_id}:any)=>{
  const restaurant=await Restaurant.findById(restaurant_id);if(!restaurant)throw new Error("Restaurant not found");
  const dishes=await Dish.find({$or:[{restaurant_id},{restaurantId:restaurant_id}]});
  return toolResult(dishes.filter(d=>isSafeDish(d,user.profile)).map(d=>d.toObject()));
 });
 server.registerTool("add_to_cart",{description:"Add a safe dish or remove it from the authenticated user's cart.",inputSchema:{dish_id:z.string(),quantity:z.number().int().min(1).max(20).optional(),remove:z.boolean().optional()},outputSchema:addOutputSchema},async({dish_id,quantity,remove}:any)=>{
  if(remove){const cart:any=await Cart.findOne({userId:user._id});if(cart){cart.items=cart.items.filter((item:any)=>item.dishId!==dish_id) as any;await cart.save();}return toolResult({status:"removed",dishId:dish_id});}
  const dish=await Dish.findById(dish_id);if(!dish)throw new Error("Dish not found");
  const summary=await addSafeDishToCart(user,dish,quantity||1);return toolResult({status:"added",dishId:dish_id,cartTotal:summary.total});
 });
 server.registerTool("view_cart",{description:"View cart contents and price breakdown.",inputSchema:{},outputSchema:cartOutputSchema},async()=>{
  try{const x=await cartSummary(String(user._id),user.profile);return toolResult({items:x.lines,subtotal:x.subtotal,charges:x.charges,total:x.total,etaMinutes:x.etaMinutes});}catch(error:any){if(error.message==="Cart is empty")return toolResult({items:[],subtotal:0,charges:0,total:0,etaMinutes:0});throw error;}
 });
 server.registerTool("preview_order",{description:"Validate the cart and create a five-minute, one-use confirmation ID without placing the order.",inputSchema:{},outputSchema:previewOutputSchema},async()=>{
  const x=await cartSummary(String(user._id),user.profile);if(x.total>user.profile.budget)throw new Error("Cart exceeds profile budget");
  const confirmationId=crypto.randomUUID();await Confirmation.create({id:confirmationId,userId:user._id,cartHash:x.hash,total:x.total,expiresAt:new Date(Date.now()+Number(process.env.CONFIRMATION_TTL_MS||300000))});
  return toolResult({confirmationId,restaurantId:x.restaurantId,items:x.lines,subtotal:x.subtotal,charges:x.charges,total:x.total,etaMinutes:x.etaMinutes});
 });
 server.registerTool("place_order",{description:"Place an order only with a valid, unexpired, unused preview confirmation ID.",inputSchema:{confirmation_id:z.string(),high_value_explicit_confirmation:z.boolean().optional()},outputSchema:orderOutputSchema},async({confirmation_id,high_value_explicit_confirmation}:any)=>{
  const confirmation:any=await Confirmation.findOne({id:confirmation_id,userId:user._id});
  if(!confirmation||confirmation.used||confirmation.expiresAt.getTime()<Date.now())throw new Error("Confirmation is invalid, expired, or already used");
  const x=await cartSummary(String(user._id),user.profile);if(x.total>user.profile.budget)throw new Error("Cart exceeds profile budget");
  if(x.hash!==confirmation.cartHash||x.total!==confirmation.total)throw new Error("Cart changed after preview; preview again");
  if(x.total>2000&&high_value_explicit_confirmation!==true)throw new Error("Explicit high-value confirmation required");
  confirmation.used=true;await confirmation.save();
  const order=await Order.create({userId:user._id,items:x.lines,subtotal:x.subtotal,charges:x.charges,total:x.total,status:"PLACED",etaMinutes:x.etaMinutes});
  await Cart.deleteOne({userId:user._id});return toolResult(order.toObject());
 });
 server.registerTool("track_order",{description:"Track one or more orders belonging to the authenticated user.",inputSchema:{order_id:z.string().optional()},outputSchema:ordersOutputSchema},async({order_id}:any)=>{
  const query:any={userId:user._id};if(order_id)query._id=order_id;const orders=await Order.find(query).sort({createdAt:-1}).limit(10);return toolResult(orders.map(order=>order.toObject()));
 });
 server.registerTool("cancel_order",{description:"Cancel an eligible order belonging to the authenticated user.",inputSchema:{order_id:z.string()},outputSchema:orderOutputSchema},async({order_id}:any)=>{
  const order:any=await Order.findOne({_id:order_id,userId:user._id});if(!order)throw new Error("Order not found");
  if(!["PLACED","ACCEPTED"].includes(order.status))throw new Error("Order cannot be cancelled");
  order.status="CANCELLED";await order.save();return toolResult(order.toObject());
 });
 return server;
}
app.post("/mcp",async(req:any,res:any)=>{try{const user=await getUser(req);const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined});await build(user).connect(transport);await transport.handleRequest(req,res,req.body);}catch(error:any){res.status(401).json({error:error.message});}});
app.get("/health",(_req,res)=>res.json({ok:true}));
const port=Number(process.env.NODE_ENV==="production"?(process.env.PORT||process.env.MCP_PORT||3001):(process.env.MCP_PORT||3001));
app.listen(port,"0.0.0.0",()=>console.log(`MCP server listening on ${port}`));
