import crypto from 'node:crypto';
import type {Express,Request,Response,NextFunction} from 'express';
import type {OrdersRepository} from './ordersRepository';
import {DispatchService,DispatchError} from './dispatchService';
import { RateWindow } from './apiRateLimit';
import { guestSessionId } from './checkoutAttempt';
export interface RecoveryCase {id:string;orderId?:string;reference:string;secretHash?:string;sessionVerifier?:string;redeemedBy?:string;redeemedAt?:number;createdAt:number;expiresAt:number;status:'PENDING'|'APPROVED'|'REJECTED';review?:{actorId:string;at:number;method:string;reference:string};}
const hash=(s:string)=>crypto.createHash('sha256').update(s).digest('hex');
const equal=(a:string,b:string)=>a.length===b.length&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
export class TrackingRecovery {
 constructor(private repo:OrdersRepository,private dispatch:DispatchService,private now=()=>Date.now()){}
 private cases(){return this.repo.dispatchState.recoveries||{};}
 private matches(c: RecoveryCase, input: {secret?:string}, verifier?:string) {
  if(c.sessionVerifier) return c.sessionVerifier === verifier;
  return !!c.secretHash && typeof input.secret === 'string' && /^[a-f\d]{64}$/i.test(input.secret) && equal(c.secretHash, hash(input.secret));
 }
 begin(input:{id:string;reference:string;secret?:string},verifier?:string){
  const privateSession = this.dispatch.guestAccess.enabled;
  if(privateSession && !verifier) throw new DispatchError(428,'CHECKOUT_SESSION_REQUIRED','Prepara la sesión en este navegador.');
  if(!/^[a-f\d-]{36}$/i.test(input?.id||'') || !/^\w[\w -]{2,149}$/.test(input?.reference||'') ||
     (!privateSession && !/^[a-f\d]{64}$/i.test(input?.secret||'')))
    throw new DispatchError(400,'INVALID_RECOVERY','Referencia o solicitud inválida.');
  return this.repo.transaction(()=>{
   const cases=this.repo.dispatchState.recoveries ||= {}, prior=cases[input.id];
   if(prior){
    if(prior.expiresAt<=this.now() || !this.matches(prior,input,verifier) || prior.reference!==input.reference)
      throw new DispatchError(409,'RECOVERY_CONFLICT','La solicitud ya existe.');
    return {id:prior.id,status:'PENDING'};
   }
   for(const [id,c] of Object.entries(cases)) if(c.expiresAt<=this.now()) delete cases[id];
   if(Object.keys(cases).length>=1000) throw new DispatchError(429,'RECOVERY_BUSY','Intenta nuevamente más tarde.');
   const order=this.repo.getAllOrders().find(o=>o.id===input.reference||o.orderNumber===input.reference||o.purchaseCode===input.reference);
   cases[input.id]={id:input.id,reference:input.reference,orderId:order?.id,
     ...(privateSession ? {sessionVerifier:verifier} : {secretHash:hash(input.secret!)}),
     createdAt:this.now(),expiresAt:this.now()+86400000,status:'PENDING'};
   return {id:input.id,status:'PENDING'};
  });
 }
 status(input:{id:string;secret?:string},verifier?:string){
  const c=this.cases()[input?.id];
  const denied=()=>new DispatchError(403,'RECOVERY_ACCESS_REQUIRED','Solicitud no disponible. Inicia una recuperación asistida.');
  if(!c || c.expiresAt<=this.now() || !this.matches(c,input,verifier)) throw denied();
  if(c.status!=='APPROVED') return {id:c.id,status:c.status};
  const o=c.orderId && this.repo.getOrderById(c.orderId);
  if(!o || o.customerAccountId) throw denied();
  if(!this.dispatch.guestAccess.enabled) return {id:c.id,status:c.status,orderId:o.id,guestAccessToken:this.dispatch.guestToken(o)};
  if(!verifier) throw new DispatchError(428,'CHECKOUT_SESSION_REQUIRED','Prepara la sesión en este navegador.');
  if(c.redeemedBy){
    if(c.redeemedBy!==verifier || !this.dispatch.guestAccess.allows(o.id,verifier)) throw denied();
    return {id:c.id,status:c.status,orderId:o.id};
  }
  return this.repo.transaction(()=>{
    this.dispatch.guestAccess.recover(o,verifier,c.review!.at);
    c.redeemedBy=verifier;
    c.redeemedAt=this.now();
    return {id:c.id,status:c.status,orderId:o.id};
  });
 }
 list(){return Object.values(this.cases()).filter(c=>c.expiresAt>this.now()).map(({id,orderId,reference,status,createdAt,review})=>({id,orderId,reference,status,createdAt,review}));}
 approve(id:string,input:{method:string;evidenceReference:string;transactionReference?:string;verifiedOwner:boolean},actorId:string){
  return this.repo.transaction(()=>{
   const c=this.cases()[id],o=c?.orderId?this.repo.getOrderById(c.orderId):undefined;
   if(!c||!o||o.customerAccountId||c.expiresAt<=this.now())throw new DispatchError(409,'RECOVERY_UNRESOLVED','Identifica el pedido y verifica al titular antes de autorizar.');
   if(input.verifiedOwner!==true||!['PAYMENT_RECEIPT_REVIEW','IN_PERSON_DOCUMENT_REVIEW'].includes(input.method)||!/^CASE-[\w.-]{6,100}$/.test(input.evidenceReference||''))throw new DispatchError(400,'OWNERSHIP_EVIDENCE_REQUIRED','Requiere comprobante original o revisión presencial del titular y referencia CASE- del expediente verificado. Un nombre, correo o teléfono no bastan.');
   if(input.method==='PAYMENT_RECEIPT_REVIEW' && (!o.payment.transactionId||input.transactionReference!==o.payment.transactionId))throw new DispatchError(409,'PAYMENT_EVIDENCE_MISMATCH','El comprobante no coincide con la transacción guardada. Utiliza revisión presencial si no existe ese dato.');
   if(c.status==='APPROVED'){
    if(c.review?.method!==input.method||c.review.reference!==input.evidenceReference)throw new DispatchError(409,'RECOVERY_CONFLICT','Ya fue autorizada con otra evidencia.');
    return {approved:true,replayed:true};
   }
   if(c.status!=='PENDING')throw new DispatchError(409,'RECOVERY_CLOSED','Solicitud cerrada.');
   if(!this.dispatch.guestAccess.enabled){
    this.repo.dispatchState.guestSecret ||= crypto.randomBytes(32).toString('base64url');
    this.repo.dispatchState.guestHashes[o.id]=hash(this.dispatch.guestToken(o));
   }
   c.status='APPROVED';c.review={actorId,at:this.now(),method:input.method,reference:input.evidenceReference};
   this.repo.dispatchState.events.push({id:crypto.randomUUID(),type:'TRACKING_ACCESS_RECOVERED',actorId,at:this.now(),detail:JSON.stringify({caseId:id,orderId:o.id,method:input.method,evidenceReference:input.evidenceReference})});
   return {approved:true};
  });
 }
}
export function mountTrackingRecovery(app:Express,repo:OrdersRepository,dispatch:DispatchService,admin:(req:Request,res:Response,next:NextFunction)=>unknown){
 const service=new TrackingRecovery(repo,dispatch),limits=new RateWindow(10000,3600000);
 const handler=(fn:(req:Request)=>unknown)=>(req:Request,res:Response)=>{res.set('Cache-Control','no-store');try{res.json(fn(req));}catch(e){if(e instanceof DispatchError)res.status(e.status).json({code:e.code,error:e.message});else res.status(500).json({error:'No se pudo completar la recuperación.'});}};
 app.use('/api/v1/tracking-recovery',(req,res,next)=>{
  const wait=limits.take(hash(req.ip||'unknown'),240);
  if(wait)return res.set('Retry-After',String(wait)).status(429).json({error:'Demasiadas consultas. Intenta más tarde.'});
  next();
 });
 app.post('/api/v1/tracking-recovery',handler(req=>service.begin(req.body,guestSessionId(req,dispatch.guestAccess,true))));
 app.post('/api/v1/tracking-recovery/status',handler(req=>service.status(req.body,guestSessionId(req,dispatch.guestAccess,true))));
 app.get('/api/v1/admin/dispatch/recoveries',admin,handler(()=>service.list()));
 app.post('/api/v1/admin/dispatch/recoveries/:id/approve',admin,handler(req=>service.approve(req.params.id,req.body,(req as any).adminSession.userId)));
}
