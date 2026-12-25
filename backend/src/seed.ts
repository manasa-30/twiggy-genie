import "./config.js"; import fs from "node:fs/promises"; import mongoose from "mongoose"; import {Restaurant,Dish} from "./models/index.js";
async function read(name:string){return JSON.parse(await fs.readFile(new URL(`../../dataset/${name}.json`,import.meta.url),"utf8"));}
async function main(){await mongoose.connect(process.env.MONGODB_URI||"mongodb://127.0.0.1:27017/twiggy_genie");const restaurants=await read("restaurants"),dishes=await read("dishes");for(const r of restaurants){r._id=r.id;r.cuisines=[r.cuisine];r.isOpen=r.is_open;}for(const d of dishes){d._id=d.id;d.restaurantId=d.restaurant_id;d.vegetarian=d.veg_type==="veg";d.jainFriendly=d.jain_friendly;d.spiceLevel=String(d.spice_level);d.preparationMinutes=d.prep_minutes;}await Restaurant.deleteMany({});await Dish.deleteMany({});await Restaurant.insertMany(restaurants,{ordered:false});await Dish.insertMany(dishes,{ordered:false});console.log(`Seeded ${restaurants.length} restaurants and ${dishes.length} dishes from dataset JSON.`);await mongoose.disconnect();}
main().catch(e=>{console.error(e);process.exit(1)});


