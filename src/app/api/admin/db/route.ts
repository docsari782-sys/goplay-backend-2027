import { NextResponse } from 'next/server';
import { createServiceRoleSupabaseClient, requireAdmin } from '../../../../utils/server-supabase';
export const runtime='nodejs';
const ALLOWED_TABLES=new Set(['categories','channels','stream_servers','playlists','app_settings','sync_versions','hero_banners','announcements','events','movie_categories','movies','channel_playback_events','channel_health','channel_health_history','channel_health_scans','sync_automations','automation_logs']);
type Filter={column:string;operator:'eq'|'neq'|'lt'|'lte'|'gt'|'gte'|'in'|'is'|'not';value:unknown;notOperator?:string};
type Body={table?:string;operation?:'select'|'insert'|'update'|'upsert'|'delete';columns?:string;payload?:unknown;filters?:Filter[];orders?:Array<{column:string;ascending?:boolean}>;limit?:number;offset?:number;count?:'exact'|'planned'|'estimated';head?:boolean;conflict?:string;returning?:boolean};
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'no-store, max-age=0'}});
export async function POST(request:Request){
 const denied=requireAdmin(request);if(denied)return denied;
 try{
  const body=await request.json() as Body;const op=body?.operation||'select';const table=body?.table;
  if(!['select','insert','update','upsert','delete'].includes(op))return json({success:false,error:'Unsupported database operation'},400);
  if(!table||!ALLOWED_TABLES.has(table))return json({success:false,error:'Table is not allowed'},400);
  if(body.filters!==undefined&&!Array.isArray(body.filters))return json({success:false,error:'Invalid filters'},400);
  const filters=body.filters||[];
  if((op==='update'||op==='delete')&&!filters.length)return json({success:false,error:'Update and delete operations require at least one filter'},400);
  if((op==='insert'||op==='upsert'||op==='update')&&(!body.payload||typeof body.payload!=='object'))return json({success:false,error:'A valid payload is required'},400);
  const db=createServiceRoleSupabaseClient();let q:any;
  if(op==='select')q=db.from(table).select(body.columns||'*',{...(body.count?{count:body.count}:{}),...(body.head?{head:true}:{})});
  else if(op==='insert'){q=db.from(table).insert(body.payload as any);if(body.returning)q=q.select(body.columns||'*');}
  else if(op==='upsert'){q=db.from(table).upsert(body.payload as any,body.conflict?{onConflict:body.conflict}:undefined);if(body.returning)q=q.select(body.columns||'*');}
  else if(op==='update'){q=db.from(table).update(body.payload as any);if(body.returning)q=q.select(body.columns||'*');}
  else{q=db.from(table).delete();if(body.returning)q=q.select(body.columns||'*');}
  for(const f of filters){
   if(!f||typeof f.column!=='string'||!f.column.trim())return json({success:false,error:'Invalid filter column'},400);
   if(f.operator==='eq')q=q.eq(f.column,f.value);else if(f.operator==='neq')q=q.neq(f.column,f.value);else if(f.operator==='lt')q=q.lt(f.column,f.value);else if(f.operator==='lte')q=q.lte(f.column,f.value);else if(f.operator==='gt')q=q.gt(f.column,f.value);else if(f.operator==='gte')q=q.gte(f.column,f.value);else if(f.operator==='in'&&Array.isArray(f.value))q=q.in(f.column,f.value);else if(f.operator==='is')q=q.is(f.column,f.value);else if(f.operator==='not')q=q.not(f.column,f.notOperator||'is',f.value);else return json({success:false,error:'Unsupported filter operator'},400);
  }
  for(const o of body.orders||[])if(typeof o.column==='string')q=q.order(o.column,{ascending:o.ascending!==false});
  const lim=Number.isInteger(body.limit)&&body.limit!>=0?Math.min(body.limit!,1000):undefined;if(lim!==undefined)q=q.limit(lim);
  if(Number.isInteger(body.offset)&&body.offset!>=0){const size=lim??1000;q=q.range(body.offset!,body.offset!+size-1);}
  const {data,error,count}=await q;if(error)return json({success:false,error:error.message,code:error.code},400);
  return json({success:true,data,count:count??null});
 }catch{return json({success:false,error:'Admin database operation failed'},500);}
}
