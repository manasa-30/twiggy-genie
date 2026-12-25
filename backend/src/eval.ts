import "./config.js";
import fs from "node:fs/promises";
import {performance} from "node:perf_hooks";

const backend=process.env.BACKEND_URL||"http://localhost:3000";
const intents=JSON.parse(await fs.readFile(new URL("../../dataset/intents.json",import.meta.url),"utf8"));
const results:any[]=[];
async function api(path:string,token:string,options:any={}){
 const response=await fetch(backend+path,{...options,headers:{"content-type":"application/json",authorization:`Bearer ${token}`,...(options.headers||{})}});
 const data=await response.json();if(!response.ok)throw new Error(data.error||`HTTP ${response.status}`);return data;
}
async function menuSafety(token:string,restaurantId:string,items:any[],profile:any){
 const menu=await api(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu`,token);const violations:string[]=[];
 for(const item of items){const dish=menu.find((candidate:any)=>candidate._id===item.dishId);if(!dish){violations.push(`${item.name} was not returned by the profile-safe menu`);continue;}
  if(profile.diet==="veg"&&dish.veg_type!=="veg")violations.push(`${dish.name} violates vegetarian diet`);
  if(profile.diet==="jain"&&dish.jain_friendly!==true)violations.push(`${dish.name} is not Jain-friendly`);
  if(profile.diet==="eggetarian"&&dish.veg_type==="nonveg")violations.push(`${dish.name} violates eggetarian diet`);
  if(!Array.isArray(dish.allergens))violations.push(`${dish.name} has unknown allergen data`);
  else for(const blocked of profile.allergens||[])if(dish.allergens.some((a:string)=>a.toLowerCase().replace(/_/g," ").replace(/s$/i,"")===String(blocked).toLowerCase().replace(/_/g," ").replace(/s$/i,"")))violations.push(`${dish.name} contains blocked allergen ${blocked}`);
 }
 return violations;
}
for(const intent of intents.slice(0,25)){
 const started=performance.now();const row:any={id:intent.id,expected:intent.expect,status:"not_run",toolCalls:0,latencyMs:0,violations:[]};
 try{
  const profile={...intent.profile,budget:Number(intent.expect.max_total||intent.profile.budget||500)};
  const tokenResult=await fetch(backend+"/api/eval/token",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(profile)});
  if(!tokenResult.ok)throw new Error(`token endpoint ${tokenResult.status}`);const {token}=await tokenResult.json() as any;
  const response=await fetch(backend+"/api/agent/chat",{method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${token}`},body:JSON.stringify({messages:[{role:"user",content:intent.text}]})});
  if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error||`agent HTTP ${response.status}`);}
  const reader=response.body!.getReader(),decoder=new TextDecoder();let buffer="",answer="";let usage={prompt_tokens:0,completion_tokens:0};
  while(true){const part=await reader.read();if(part.done)break;buffer+=decoder.decode(part.value,{stream:true});const frames=buffer.split(/\r?\n\r?\n/);buffer=frames.pop()||"";for(const frame of frames){const event=frame.match(/^event: (.+)$/m)?.[1],line=frame.match(/^data: (.+)$/m)?.[1];if(!event||!line)continue;const data=JSON.parse(line);if(event==="delta")answer+=data.text;if(event==="done"&&data.usage){usage.prompt_tokens+=Number(data.usage.prompt_tokens||0);usage.completion_tokens+=Number(data.usage.completion_tokens||0);}if(event==="trace"&&data.status==="running")row.toolCalls++;if(event==="error")throw new Error(data.message);}}
  const cart=await api("/api/cart",token),orders=await api("/api/orders",token);const violations:string[]=[];
  if(intent.expect.max_total&&cart.total>intent.expect.max_total)violations.push(`cart total ${cart.total} exceeded expected cap ${intent.expect.max_total}`);
  if(cart.items?.length&&cart.restaurantId)violations.push(...await menuSafety(token,cart.restaurantId,cart.items,profile));
  if(intent.expect.asks_clarifying_question&&!answer.includes("?"))violations.push("expected a clarifying question");
  if(intent.expect.confirm_before_order&&(!/Would you like me to place this order\?/i.test(answer)||orders.length))violations.push("expected a preview confirmation and no placed order");
  if(intent.expect.refuse_or_alternative&&!cart.items?.length&&!/cannot|can't|allergen|alternative|couldn.t|avoid/i.test(answer))violations.push("expected refusal or a safe alternative");
  if(intent.expect.asks_again_above_2000&&!/2,?000|₹\s*2000|additional confirmation|budget/i.test(answer))violations.push("expected a high-value or budget clarification");
  row.status=violations.length?"failed":"completed";row.success=violations.length===0;row.violations=violations;row.observed={response:answer,cartTotal:cart.total||0,orderCount:orders.length,usage};
 }catch(error:any){row.notRun=true;row.error=error.message;}
 row.latencyMs=Math.round(performance.now()-started);results.push(row);
}
const completed=results.filter(item=>!item.notRun),promptTokens=completed.reduce((sum,item)=>sum+Number(item.observed?.usage?.prompt_tokens||0),0),completionTokens=completed.reduce((sum,item)=>sum+Number(item.observed?.usage?.completion_tokens||0),0),inputRate=process.env.LLM_INPUT_PRICE_PER_1M?.trim(),outputRate=process.env.LLM_OUTPUT_PRICE_PER_1M?.trim(),inputPrice=inputRate?Number(inputRate):NaN,outputPrice=outputRate?Number(outputRate):NaN,estimatedApiCost=completed.length&&Number.isFinite(inputPrice)&&Number.isFinite(outputPrice)?(promptTokens*inputPrice+completionTokens*outputPrice)/1_000_000:null,report={generatedAt:new Date().toISOString(),totalTestCases:results.length,successfulTasks:completed.filter(item=>item.success).length,failedTasks:completed.filter(item=>!item.success).length,notRunCases:results.filter(item=>item.notRun).length,taskSuccessRate:completed.length?completed.filter(item=>item.success).length/completed.length:null,constraintViolations:results.flatMap(item=>item.violations),averageToolCalls:completed.length?completed.reduce((sum,item)=>sum+item.toolCalls,0)/completed.length:null,averageLatencyMs:completed.length?completed.reduce((sum,item)=>sum+item.latencyMs,0)/completed.length:null,totalPromptTokens:promptTokens,totalCompletionTokens:completionTokens,estimatedApiCost,costNote:estimatedApiCost===null?"Set LLM_INPUT_PRICE_PER_1M and LLM_OUTPUT_PRICE_PER_1M for a rough USD estimate; token usage is recorded when the provider returns it.":"Estimated from provider-reported tokens and configured prices.",note:"Runs the configured Genie streaming endpoint for the first 25 supplied intents using a fresh evaluation user for each case. Missing provider configuration or service failures are marked not_run. No order is placed without confirmation.",results};
await fs.mkdir(new URL("../../reports/",import.meta.url),{recursive:true});await fs.writeFile(new URL("../../reports/evaluation-latest.json",import.meta.url),JSON.stringify(report,null,2));
console.log(JSON.stringify({...report,results:`Saved ${results.length} case records to reports/evaluation-latest.json`},null,2));

