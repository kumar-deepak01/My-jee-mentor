import {createHash,createHmac,randomUUID,timingSafeEqual} from 'node:crypto';
import {BlobPreconditionFailedError,get,put} from '@vercel/blob';
import { findDoubtFacultyByLoginId, isFacultySessionRevoked, revokeFacultySession, updateFacultyLoginAttempts, verifyPin } from './doubts-db.js';

const COOKIE='mjm_faculty_session';
const SESSION_SECONDS=8*60*60;
const RESOURCE_PATH='mjm-data/faculty-resources.json';
const JOB_PATH='mjm-data/career-jobs.json';
const TYPES=new Set(['PDF','PPT','Image','Doc']);

class ApiError extends Error{constructor(status,code,message){super(message);this.status=status;this.code=code}}
const json=(value,status=200,headers={})=>Response.json(value,{status,headers:{'cache-control':'no-store',...headers}});

function requireConfig(names){const missing=names.filter(name=>!process.env[name]||(name==='FACULTY_SESSION_SECRET'&&process.env[name].length<32));for(const name of missing)console.error(`Faculty configuration missing: ${name}`);if(missing.length)throw new ApiError(503,'FACULTY_CONFIG_MISSING','Faculty service is not configured yet.')}
function blobConfig(){requireConfig(['BLOB_READ_WRITE_TOKEN'])}
function facultyConfig(){requireConfig(['FACULTY_SESSION_SECRET','BLOB_READ_WRITE_TOKEN'])}
function sanitizedErrorMessage(error){let message=String(error?.message||error||'Unknown error');for(const name of ['BLOB_READ_WRITE_TOKEN','FACULTY_ID','FACULTY_PASSWORD','FACULTY_SESSION_SECRET']){const secret=process.env[name];if(secret)message=message.split(secret).join('[redacted]')}return message.slice(0,1000)}
export function logFacultyError(label,error){console.error(label,{name:String(error?.name||'Error'),message:sanitizedErrorMessage(error),...(error?.code?{code:String(error.code)}:{}),...(error?.status?{status:Number(error.status)}:{})})}
function safeEqual(left,right){
  const a=createHash('sha256').update(String(left)).digest(),b=createHash('sha256').update(String(right)).digest();
  return timingSafeEqual(a,b)&&String(left).length===String(right).length;
}
function encode(value){return Buffer.from(value).toString('base64url')}
function sign(payload){return createHmac('sha256',process.env.FACULTY_SESSION_SECRET).update(payload).digest('base64url')}
function makeSession(role='resource',facultyId='',sessionVersion=0,loginId=''){const payload=encode(JSON.stringify({sid:randomUUID(),role,facultyId,sessionVersion,loginId,exp:Math.floor(Date.now()/1000)+SESSION_SECONDS}));return `${payload}.${sign(payload)}`}
function cookie(token,age=SESSION_SECONDS){return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`}
function readSessionToken(request){
  if(!process.env.FACULTY_SESSION_SECRET)return false;
  const cookieValue=(request.headers.get('cookie')||'').split(';').map(part=>part.trim()).find(part=>part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length+1);
  if(!cookieValue)return false;
  let token;try{token=decodeURIComponent(cookieValue)}catch{return false}
  const [payload,signature,...extra]=token.split('.');if(!payload||!signature||extra.length)return false;
  const expected=Buffer.from(sign(payload)),received=Buffer.from(signature);
  if(expected.length!==received.length||!timingSafeEqual(expected,received))return false;
  try{const data=JSON.parse(Buffer.from(payload,'base64url').toString());return data.exp>Date.now()/1000?{...data,role:data.role||'resource'}:false}catch{return false}
}
async function getFacultySession(request){const session=readSessionToken(request);if(!session||(session.sid&&await isFacultySessionRevoked(session.sid)))return null;if(session.role==='doubts'){const faculty=await findDoubtFacultyByLoginId(session.loginId);if(!faculty||Number(faculty.active)!==1||Number(faculty.session_version||0)!==Number(session.sessionVersion||0))return null;return{...session,faculty}}if(session.role==='resource')return session;return null}
async function requireSession(request,role='resource'){const session=await getFacultySession(request);if(!session)throw new ApiError(401,'LOGIN_REQUIRED','Log in to manage resources.');if(session.role!==role)throw new ApiError(403,'ROLE_FORBIDDEN','This faculty account cannot access this portal.');return session}
export async function getFacultySessionInfo(request){return getFacultySession(request)}
export async function hasFacultySession(request){return Boolean(await getFacultySession(request))}
function enforceOrigin(request){const origin=request.headers.get('origin');if(!origin||new URL(origin).origin!==new URL(request.url).origin)throw new ApiError(403,'ORIGIN_DENIED','Request origin is not allowed.')}
function requesterIp(request){return(request.headers.get('x-forwarded-for')||request.headers.get('x-real-ip')||'unknown').split(',')[0].trim().slice(0,100)}
function lockKey(ip,id){return createHmac('sha256',process.env.FACULTY_SESSION_SECRET).update(`${ip}\0${id}`).digest('hex')}
function validateDriveLink(value){
  if(typeof value!=='string'||value.length>2048)throw new ApiError(400,'INVALID_LINK','Enter a valid Google Drive link.');
  let parsed;try{parsed=new URL(value.trim())}catch{throw new ApiError(400,'INVALID_LINK','Enter a valid Google Drive link.')}
  if(parsed.protocol!=='https:'||!['drive.google.com','docs.google.com'].includes(parsed.hostname)||parsed.username||parsed.password||parsed.port)throw new ApiError(400,'INVALID_LINK','Only https links from drive.google.com or docs.google.com are allowed.');
  const match=parsed.pathname.match(/\/(?:file\/d|(?:presentation|document|spreadsheets)\/d|drive\/(?:u\/\d+\/)?folders)\/([A-Za-z0-9_-]+)/);
  const driveId=match?.[1]||parsed.searchParams.get('id')||null;
  if(driveId&&!/^[A-Za-z0-9_-]{1,200}$/.test(driveId))throw new ApiError(400,'INVALID_LINK','The Drive file ID is not valid.');
  const folderOnly=/\/drive\/(?:u\/\d+\/)?folders\//.test(parsed.pathname)||(!driveId&&/\/drive\/(?:my-drive|shared-with-me)/.test(parsed.pathname));
  if(!driveId&&!folderOnly)throw new ApiError(400,'INVALID_LINK','This Drive link does not contain a supported file or folder ID.');
  return{url:parsed.toString(),driveId,folderOnly};
}
function validateResource(body){
  const title=typeof body?.title==='string'?body.title.trim().replace(/[\u0000-\u001f\u007f]/g,''):'';
  if(!title||title.length>80)throw new ApiError(400,'INVALID_TITLE','Title is required and must be 80 characters or fewer.');
  const type=String(body?.type||'');if(!TYPES.has(type))throw new ApiError(400,'INVALID_TYPE','Choose PDF, PPT, Image or Doc.');
  const link=validateDriveLink(body?.url);
  return{id:randomUUID(),title,type,driveId:link.driveId,url:link.url,createdAt:new Date().toISOString(),folderOnly:link.folderOnly};
}
async function readResources(){
  const stored=await get(RESOURCE_PATH,{access:'private',token:process.env.BLOB_READ_WRITE_TOKEN,useCache:false});
  if(!stored)return{items:[],etag:null};
  if(stored.statusCode!==200||!stored.stream)throw new ApiError(503,'RESOURCE_STORE_READ_FAILED','Could not read the resource list.');
  let items;try{items=JSON.parse(await new Response(stored.stream).text())}catch{throw new ApiError(503,'RESOURCE_STORE_INVALID','The stored resource list is invalid.')}
  if(!Array.isArray(items))throw new ApiError(503,'RESOURCE_STORE_INVALID','The stored resource list is invalid.');
  return{items,etag:stored.blob.etag};
}
async function writeResources(items,etag){
  return put(RESOURCE_PATH,JSON.stringify(items),{access:'private',token:process.env.BLOB_READ_WRITE_TOKEN,contentType:'application/json; charset=utf-8',cacheControlMaxAge:60,allowOverwrite:Boolean(etag),...(etag?{ifMatch:etag}:{})});
}
async function mutateResources(mutator){
  for(let attempt=0;attempt<5;attempt++){
    const{items,etag}=await readResources(),next=mutator([...items]);
    try{await writeResources(next,etag);return next}
    catch(error){const collision=!etag&&/already.?exists|precondition/i.test(String(error?.name||error?.message));if((error instanceof BlobPreconditionFailedError||collision)&&attempt<4)continue;throw error}
  }
  throw new ApiError(409,'RESOURCE_CONFLICT','The list changed at the same time. Please try again.');
}
function publicResource(item){return{...item,previewUrl:item.folderOnly?null:`https://drive.google.com/file/d/${encodeURIComponent(item.driveId)}/preview`,thumbnailUrl:item.folderOnly?null:`https://drive.google.com/thumbnail?id=${encodeURIComponent(item.driveId)}&sz=w400`}}
function validateJob(body,existing={}){
  const clean=(value,max)=>String(value??'').trim().replace(/[\u0000-\u001f\u007f]/g,'').slice(0,max);
  const title=clean(body?.title,100),subject=clean(body?.subject,100),location=clean(body?.location,100),type=String(body?.type||''),description=clean(body?.description,1200),eligibility=clean(body?.eligibility,800),lastDate=clean(body?.lastDate,10);
  if(!title||!subject||!location||!description||!eligibility||!/^\d{4}-\d{2}-\d{2}$/.test(lastDate)||!['Full-time','Part-time'].includes(type))throw new ApiError(400,'INVALID_JOB','Complete all job fields and choose a valid job type and last date.');
  return{id:existing.id||randomUUID(),title,subject,location,type,description,eligibility,lastDate,createdAt:existing.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString()};
}
async function readJobs(){const stored=await get(JOB_PATH,{access:'private',token:process.env.BLOB_READ_WRITE_TOKEN,useCache:false});if(!stored)return{items:[],etag:null};if(stored.statusCode!==200||!stored.stream)throw new ApiError(503,'JOB_STORE_READ_FAILED','Could not read job postings.');let items;try{items=JSON.parse(await new Response(stored.stream).text())}catch{throw new ApiError(503,'JOB_STORE_INVALID','The stored job list is invalid.')}if(!Array.isArray(items))throw new ApiError(503,'JOB_STORE_INVALID','The stored job list is invalid.');return{items,etag:stored.blob.etag}}
async function mutateJobs(mutator){for(let attempt=0;attempt<5;attempt++){const{items,etag}=await readJobs(),next=mutator([...items]);try{await put(JOB_PATH,JSON.stringify(next),{access:'private',token:process.env.BLOB_READ_WRITE_TOKEN,contentType:'application/json; charset=utf-8',cacheControlMaxAge:60,allowOverwrite:Boolean(etag),...(etag?{ifMatch:etag}:{})});return next}catch(error){const collision=!etag&&/already.?exists|precondition/i.test(String(error?.name||error?.message));if((error instanceof BlobPreconditionFailedError||collision)&&attempt<4)continue;throw error}}throw new ApiError(409,'JOB_CONFLICT','The job list changed at the same time. Please try again.')}

export async function handleFacultyRequest(request){
  try{
    const url=new URL(request.url),action=url.searchParams.get('action')||'';
    if(request.method==='GET'&&['resources','jobs'].includes(action)){const current=await getFacultySession(request);if(current?.role==='doubts')throw new ApiError(403,'ROLE_FORBIDDEN','This faculty account cannot access resource tools.');blobConfig();if(action==='resources'){const{items}=await readResources();return json({ok:true,resources:items.map(publicResource)});}const{items}=await readJobs();return json({ok:true,jobs:items.filter(job=>job.lastDate>=new Date().toISOString().slice(0,10)).sort((a,b)=>a.lastDate.localeCompare(b.lastDate))});}
    if(request.method==='GET'&&action==='job-list'){await requireSession(request,'resource');blobConfig();const{items}=await readJobs();return json({ok:true,jobs:items});}
    if(request.method==='GET'&&action==='me'){
      const session=await getFacultySession(request);
      return json(session?{ok:true,role:session.role,redirect:session.role==='doubts'?'/faculty/doubts':'/login.html'}:{ok:false});
    }
    if(!['POST','PUT','PATCH','DELETE'].includes(request.method))return json({ok:false,code:'METHOD_NOT_ALLOWED',message:'Method not allowed.'},405);
    enforceOrigin(request);
    if(action==='logout'&&request.method==='POST'){
      const session=readSessionToken(request);
      if(session?.sid)await revokeFacultySession(session.sid,session.exp*1000);
      return json({ok:true},200,{'set-cookie':cookie('',0)});
    }
    facultyConfig();
    if(action==='login'&&request.method==='POST'){
      const body=await request.json(),id=typeof body?.id==='string'?body.id.trim().slice(0,200):'',password=typeof body?.password==='string'?body.password.slice(0,500):'';
      const account=await findDoubtFacultyByLoginId(id);
      const dummyHash='4b19'.repeat(8)+':'+('00'.repeat(64));
      const doubtPasswordOk=verifyPin(password||'invalid-dummy-input',account?.password_hash||dummyHash);
      const resourceConfigured=Boolean(process.env.FACULTY_ID&&process.env.FACULTY_PASSWORD);
      const resourceIdOk=resourceConfigured&&Boolean(id)&&safeEqual(id.toLocaleLowerCase('en-US'),String(process.env.FACULTY_ID).trim().toLocaleLowerCase('en-US'));
      const resourcePasswordOk=resourceConfigured&&Boolean(password)&&safeEqual(password,process.env.FACULTY_PASSWORD);
      const isDoubts=Boolean(account&&Number(account.active)===1&&doubtPasswordOk);
      const isResource=resourceIdOk&&resourcePasswordOk;
      const valid=isDoubts||isResource;
      const normalizedId=id.toLocaleLowerCase('en-US');
      const ip=requesterIp(request);
      const attemptKeys=[lockKey('login-id',normalizedId),lockKey('login-ip',ip)];
      const throttle=await updateFacultyLoginAttempts(attemptKeys,{success:valid});
      if(throttle.locked||throttle.blocked)throw new ApiError(429,'LOGIN_LOCKED','Invalid ID or password.');
      if(!valid)throw new ApiError(401,'INVALID_CREDENTIALS','Invalid ID or password.');
      const role=isDoubts?'doubts':'resource';
      const session=makeSession(role,account?.id||'',Number(account?.session_version||0),account?.login_id||'');
      return json({ok:true,role,redirect:role==='doubts'?'/faculty/doubts':'/login.html'},200,{'set-cookie':cookie(session)});
    }
    await requireSession(request,'resource');
    if(action==='add'&&request.method==='POST'){
      const item=validateResource(await request.json());
      const items=await mutateResources(current=>{
        if(current.some(existing=>existing.driveId&&item.driveId?existing.driveId===item.driveId:existing.url===item.url))throw new ApiError(409,'DUPLICATE_RESOURCE','This Drive link has already been added.');
        return[item,...current];
      });
      return json({ok:true,resource:publicResource(items[0]),resources:items.map(publicResource)},201);
    }
    if(action==='job-add'&&request.method==='POST'){const item=validateJob(await request.json());const jobs=await mutateJobs(current=>[item,...current.filter(job=>job.id!==item.id)]);return json({ok:true,jobs},201);}
    if(action==='job-update'&&['PUT','PATCH'].includes(request.method)){const body=await request.json(),id=typeof body?.id==='string'?body.id:'';if(!/^[0-9a-f-]{36}$/i.test(id))throw new ApiError(400,'INVALID_JOB_ID','Job not found.');let updated=false;const jobs=await mutateJobs(current=>{if(!current.some(job=>job.id===id))throw new ApiError(404,'JOB_NOT_FOUND','Job not found.');updated=true;return current.map(job=>job.id===id?validateJob(body,job):job)});if(!updated)throw new ApiError(404,'JOB_NOT_FOUND','Job not found.');return json({ok:true,jobs});}
    if(action==='job-delete'&&request.method==='DELETE'){const body=await request.json(),id=typeof body?.id==='string'?body.id:'';if(!/^[0-9a-f-]{36}$/i.test(id))throw new ApiError(400,'INVALID_JOB_ID','Job not found.');let removed=false;const jobs=await mutateJobs(current=>current.filter(job=>{if(job.id===id){removed=true;return false}return true}));if(!removed)throw new ApiError(404,'JOB_NOT_FOUND','Job not found.');return json({ok:true,jobs});}
    if(action==='delete'&&request.method==='DELETE'){
      const body=await request.json(),id=typeof body?.id==='string'?body.id:'';if(!/^[0-9a-f-]{36}$/i.test(id))throw new ApiError(400,'INVALID_RESOURCE_ID','Resource not found.');
      let removed=false;const items=await mutateResources(current=>current.filter(item=>{if(item.id===id){removed=true;return false}return true}));
      if(!removed)throw new ApiError(404,'RESOURCE_NOT_FOUND','Resource not found.');
      return json({ok:true,resources:items.map(publicResource)});
    }
    if(action==='update'&&['PUT','PATCH'].includes(request.method)){
      const body=await request.json(),id=typeof body?.id==='string'?body.id:'';
      if(!/^[0-9a-f-]{36}$/i.test(id))throw new ApiError(400,'INVALID_RESOURCE_ID','Resource not found.');
      const validated=validateResource(body),updatedAt=new Date().toISOString();
      let updated=false;
      const items=await mutateResources(current=>{
        const existing=current.find(item=>item.id===id);
        if(!existing)throw new ApiError(404,'RESOURCE_NOT_FOUND','Resource not found.');
        if(current.some(item=>item.id!==id&&(item.driveId&&validated.driveId?item.driveId===validated.driveId:item.url===validated.url)))throw new ApiError(409,'DUPLICATE_RESOURCE','This Drive link has already been added.');
        updated=true;
        return current.map(item=>item.id===id?{...item,title:validated.title,type:validated.type,driveId:validated.driveId,url:validated.url,folderOnly:validated.folderOnly,updatedAt}:item);
      });
      if(!updated)throw new ApiError(404,'RESOURCE_NOT_FOUND','Resource not found.');
      return json({ok:true,resource:publicResource(items.find(item=>item.id===id)),resources:items.map(publicResource)});
    }
    throw new ApiError(404,'ACTION_NOT_FOUND','This faculty action is not available.');
  }catch(error){
    if(error instanceof ApiError)return json({ok:false,code:error.code,message:error.message},error.status);
    logFacultyError('Faculty resource API error:',error);
    return json({ok:false,code:'SERVICE_ERROR',message:'The faculty service is temporarily unavailable.'},500);
  }
}
