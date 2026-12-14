import { NextResponse } from 'next/server';
import { createServiceRoleSupabaseClient, requireAdmin } from '../../../../utils/server-supabase';
export const runtime='nodejs';
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'no-store, max-age=0'}});
export async function POST(request:Request){
 const denied=requireAdmin(request);if(denied)return denied;
 try{
  const form=await request.formData();const bucket=form.get('bucket');const path=form.get('path');const file=form.get('file');
  if(bucket!=='hero-banners')return json({success:false,error:'Storage bucket is not allowed'},400);
  if(typeof path!=='string'||!path.trim()||path.startsWith('/')||path.split('/').some(p=>p==='..'||p==='.' ))return json({success:false,error:'Invalid storage path'},400);
  if(!(file instanceof File))return json({success:false,error:'An image file is required'},400);
  const allowed=new Set(['image/jpeg','image/png','image/webp','image/gif','image/avif']);
  if(!allowed.has(file.type))return json({success:false,error:'Unsupported image type'},415);
  if(file.size<=0||file.size>4*1024*1024)return json({success:false,error:'Image size must not exceed 4 MB'},413);
  const db=createServiceRoleSupabaseClient();const {data,error}=await db.storage.from(bucket).upload(path,file,{cacheControl:String(form.get('cacheControl')||'3600'),upsert:form.get('upsert')==='true',contentType:file.type});
  if(error)return json({success:false,error:error.message},400);
  const {data:publicData}=db.storage.from(bucket).getPublicUrl(data.path);
  return json({success:true,data,publicUrl:publicData.publicUrl});
 }catch{return json({success:false,error:'Image upload failed'},500);}
}
