import './load-env.js';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import leads from './routes/leads.js';
import facultyRoute from './faculty-route.js';
import studentReviewRoute from './student-review-route.js';
import feesRoute from './fees-route.js';
import financeRoute from './finance-route.js';
import doubtsRoute from './doubts-route.js';
import {renderAdminDoubtsResponse,renderFacultyDoubtsResponse,renderLegacyFacultyDoubtsRedirect} from './doubts-pages.js';
import {getFacultySessionInfo} from './_faculty-handler.js';
import {CHAT_FALLBACK,handleChatRequest} from './_chat-handler.js';
const app=express(),here=path.dirname(fileURLToPath(import.meta.url)),clientRoot=path.resolve(here,'../client');
app.disable('x-powered-by');app.set('trust proxy',1);
app.use((req,res,next)=>{if(process.env.NODE_ENV==='production'&&!req.secure)return res.redirect(301,`https://${req.headers.host}${req.originalUrl}`);next()});
app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'","https://www.googletagmanager.com","https://challenges.cloudflare.com","https://cdn.jsdelivr.net"],styleSrc:["'self'","'unsafe-inline'","https://fonts.googleapis.com","https://challenges.cloudflare.com"],fontSrc:["'self'","https://fonts.gstatic.com"],imgSrc:["'self'","data:","https://i.ytimg.com","https:"],connectSrc:["'self'","https://challenges.cloudflare.com","https://cdn.jsdelivr.net","https://blob.vercel-storage.com","https://*.blob.vercel-storage.com"],mediaSrc:["'self'","https://*.blob.vercel-storage.com","blob:"],frameSrc:["https://www.youtube-nocookie.com","https://maps.google.com","https://drive.google.com","https://challenges.cloudflare.com"],objectSrc:["'none'"],upgradeInsecureRequests:[]} },crossOriginEmbedderPolicy:false}));
const allowed=(process.env.ALLOWED_ORIGIN||'http://localhost:3000').split(',').map(x=>x.trim());
app.use(cors({origin(origin,cb){if(!origin||allowed.includes(origin))return cb(null,true);return cb(new Error('Origin not allowed'))},credentials:true,methods:['GET','POST','PATCH','PUT','DELETE']}));
app.use('/api/doubts',express.raw({type:['video/*','application/octet-stream'],limit:'20mb'}));
app.use(express.json({limit:'20kb'}));app.use(cookieParser());
app.all('/api/faculty',facultyRoute);
app.all('/api/student-reviews',studentReviewRoute);
app.all('/api/fees',feesRoute);
app.all('/api/finance',financeRoute);
app.all('/api/doubts',doubtsRoute);
app.get('/api/config',(req,res)=>res.json({turnstileSiteKey:process.env.TURNSTILE_SITE_KEY||''}));
app.use('/api',leads);
app.all('/api/chat',async(req,res)=>{try{const result=await handleChatRequest({method:req.method,body:req.body,ip:req.ip});res.set('Cache-Control','no-store').status(result.status).json(result.body);}catch{res.set('Cache-Control','no-store').status(200).json({reply:CHAT_FALLBACK});}});
app.get(['/fees', '/fees/due'], (req, res) => res.sendFile(path.join(clientRoot, 'fees.html')));
app.get('/finance', (req, res) => res.sendFile(path.join(clientRoot, 'finance.html')));
app.get('/login.html', async (req, res, next) => {
  try {
    const session=await getFacultySessionInfo(new Request(`${req.protocol}://${req.get('host')}${req.originalUrl}`,{headers:{cookie:req.headers.cookie||''}}));
    if(session?.role==='doubts')return res.redirect(302,'/faculty/doubts');
    return res.sendFile(path.join(here,'templates','faculty-login-shell.html'),{headers:{'cache-control':'no-store','x-robots-tag':'noindex, follow'}});
  } catch(error) { return next(error); }
});
app.get('/admin/doubts', async (req, res) => {
  const response = renderAdminDoubtsResponse(new Request(`${req.protocol}://${req.get('host')}${req.originalUrl}`, { headers: { cookie: req.headers.cookie || '' } }));
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.status(response.status).send(Buffer.from(await response.arrayBuffer()));
});
app.get('/faculty/doubts', async (req, res) => {
  const request=new Request(`${req.protocol}://${req.get('host')}${req.originalUrl}`,{headers:{cookie:req.headers.cookie||''}});
  const response=await renderFacultyDoubtsResponse(request);
  response.headers.forEach((value,name)=>res.setHeader(name,value));
  res.status(response.status).send(Buffer.from(await response.arrayBuffer()));
});
app.get('/faculty/:slug', async (req, res, next) => {
  const slug = String(req.params.slug || '');
  if (!slug.startsWith('doubts-')) return next();
  const response = renderLegacyFacultyDoubtsRedirect();
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.status(response.status).send(Buffer.from(await response.arrayBuffer()));
});
app.use(express.static(clientRoot,{
  extensions:['html'],
  index:'index.html',
  maxAge:process.env.NODE_ENV==='production'?'1d':0,
  setHeaders(res, filePath){
    if(filePath.endsWith('.js'))res.setHeader('Content-Type','application/javascript; charset=utf-8');
    if(filePath.endsWith('.html'))res.setHeader('Content-Type','text/html; charset=utf-8');
    if(filePath.endsWith('.css'))res.setHeader('Content-Type','text/css; charset=utf-8');
  }
}));
app.use((req,res)=>res.status(404).sendFile(path.join(clientRoot,'404.html')));
app.use((err,req,res,next)=>{if(res.headersSent)return next(err);res.status(400).json({message:'Request could not be processed.'})});
const port=Number(process.env.PORT)||3000;app.listen(port,'0.0.0.0',()=>console.log(`My JEE Mentor server listening on ${port}`));
