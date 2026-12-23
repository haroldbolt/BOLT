import React,{useState,useEffect} from 'react';
import {api} from '../../lib/api';
import {PACKAGING_TEMPLATES,type PackagingProfile} from '../../lib/packagingProfiles';
type Candidate={productId:string;variantId:string;name:string;presentation:string;family:string;shopifyGrams?:number;declaredGrams?:number;revision:string;pending:boolean;restricted:boolean;conflict:boolean};
const field='border rounded-xl p-2 w-full bg-white';
export function PackagingProfilesPanel(){
 const [profiles,setProfiles]=useState<PackagingProfile[]>([]);const [candidates,setCandidates]=useState<Candidate[]>([]);
 const [template,setTemplate]=useState(0);const [draft,setDraft]=useState<Record<string,string>>({});
 const [profileId,setProfileId]=useState('');const [source,setSource]=useState('SHOPIFY');
 const [query,setQuery]=useState('');const [selected,setSelected]=useState<string[]>([]);const [evidence,setEvidence]=useState('');
 const [message,setMessage]=useState('');const [busy,setBusy]=useState(false);
 const load=async()=>{const r=await api.transportAdmin('packaging');setProfiles(r.profiles);setCandidates(r.candidates);};
 useEffect(()=>{load().catch(e=>setMessage(e.message));},[]);
 const run=async(fn:()=>Promise<void>)=>{setBusy(true);try{await fn();}catch(e:any){setMessage(e.message);}finally{setBusy(false);}};
 const profile=profiles.find(p=>p.id===profileId);
 const grams=(c:Candidate)=>source==='SHOPIFY'?c.shopifyGrams:c.declaredGrams;
 const eligible=(c:Candidate)=>!!profile && c.family===profile.family && c.pending && !c.restricted && !c.conflict && !!grams(c) && grams(c)!<=profile.maxProductGrams;
 const shown=candidates.filter(c=>(!profile||c.family===profile.family) && `${c.name} ${c.presentation} ${c.variantId}`.toLowerCase().includes(query.toLowerCase()));
 return <section className="bg-white border rounded-2xl p-4 space-y-4">
  <h3 className="font-bold">Perfiles de empaque por lote</h3>
  <p className="text-sm">Comida para perro y gato, arenas y antipulgas. Registra el máximo comprobado de un empaque y aplícalo a las presentaciones que caben en él. El peso de cada unidad incluye su envase original.</p>
  <p role="status" className="text-sm text-red-700">{message}</p>
  <details><summary className="font-semibold cursor-pointer">Registrar un perfil verificado</summary>
   <form className="space-y-3 mt-3" onSubmit={e=>{e.preventDefault();void run(async()=>{
    const t=PACKAGING_TEMPLATES[template];
    const p=await api.transportAdmin('packaging','POST',{confirmed:true,profile:{name:draft.name||t.name,family:t.family,
     maxProductGrams:Number(draft.max),packagingGrams:Number(draft.pack),dimensionsCm:[Number(draft.l),Number(draft.w),Number(draft.h)],evidence:draft.evidence}});
    await load();setProfileId(p.id);setSelected([]);setMessage('Perfil verificado guardado. Selecciona las presentaciones compatibles.');
   });}}>
    <label className="block">Tipo de empaque<select className={field} value={template} onChange={e=>{setTemplate(Number(e.target.value));setDraft({});}}>{PACKAGING_TEMPLATES.map((t,i)=><option key={i} value={i}>{t.name}</option>)}</select></label>
    <label className="block">Nombre del perfil<input className={field} value={draft.name??''} placeholder={PACKAGING_TEMPLATES[template].name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
    <div className="grid sm:grid-cols-2 gap-3">{[['max','Peso máximo del producto con envase (g)'],['pack','Embalaje adicional por unidad (g)'],['l','Largo del paquete (cm)'],['w','Ancho del paquete (cm)'],['h','Alto del paquete (cm)']].map(([key,label])=><label key={key}>{label}<input className={field} required type="number" min={key==='pack'?0:key==='max'?1:0.01} step={['max','pack'].includes(key)?1:'any'} value={draft[key]??''} onChange={e=>setDraft({...draft,[key]:e.target.value})}/></label>)}</div>
    <label className="block">Fuente de las medidas<input className={field} required minLength={8} maxLength={2000} value={draft.evidence??''} placeholder="Ficha del proveedor o registro de medición, fecha y empaque" onChange={e=>setDraft({...draft,evidence:e.target.value})}/></label>
    <label className="flex gap-2"><input type="checkbox" required key={JSON.stringify(draft)+template}/> Confirmo que estos límites y medidas están verificados para el paquete cerrado.</label>
    <button disabled={busy} className="bg-red-600 text-white rounded-xl p-3">Guardar perfil</button>
   </form>
  </details>
  <form className="space-y-3" onSubmit={e=>{e.preventDefault();void run(async()=>{
   const result=await api.transportAdmin('packaging/apply','POST',{profileId,weightSource:source,evidence,confirmed:true,
    items:candidates.filter(c=>selected.includes(c.variantId)).map(c=>({variantId:c.variantId,revision:c.revision}))});
   await load();setSelected([]);setMessage(`Referencias actualizadas ${result.applied.length}. Seleccionadas que siguen pendientes ${result.pending.length}. Las fichas anteriores se conservan.`);
  });}}>
   <label className="block">Perfil verificado<select className={field} required value={profileId} onChange={e=>{setProfileId(e.target.value);setSelected([]);}}><option value="">Selecciona un perfil</option>{profiles.map(p=><option key={p.id} value={p.id}>{p.name} · máximo {p.maxProductGrams} g + {p.packagingGrams} g</option>)}</select></label>
   <label className="block">Fuente del peso<select className={field} value={source} onChange={e=>{setSource(e.target.value);setSelected([]);}}><option value="SHOPIFY">Peso registrado en Shopify</option><option value="DECLARED">Contenido declarado, pendiente de confirmar envase</option></select></label>
   <p className="text-sm">Selecciona una fuente únicamente después de comprobar que cubre el peso de la unidad completa con su envase. Las referencias sin peso y los casos con condiciones pendientes permanecen en revisión. En antipulgas no se usan los kg del animal.</p>
   <input className={field} aria-label="Filtrar referencias del perfil" placeholder="Buscar nombre, presentación o ID" value={query} onChange={e=>setQuery(e.target.value)}/>
   <button type="button" className="underline text-red-700" onClick={()=>setSelected(shown.filter(eligible).map(c=>c.variantId))}>Seleccionar todas las compatibles del filtro</button>
   <button type="button" className="ml-3 underline" onClick={()=>setSelected([])}>Limpiar selección</button>
   <p className="text-sm">{selected.length} seleccionadas · {shown.length} referencias del filtro · se muestran las primeras 100</p>
   <div className="max-h-80 overflow-auto space-y-2">{shown.slice(0,100).map(c=><label key={c.variantId} className="flex gap-2 border rounded-xl p-2 text-sm"><input type="checkbox" disabled={!eligible(c)||busy} checked={selected.includes(c.variantId)} onChange={e=>setSelected(e.target.checked?[...selected,c.variantId]:selected.filter(id=>id!==c.variantId))}/><span>{c.name} · {c.presentation}<br/>{grams(c)?`${grams(c)} g`:'Peso pendiente'} · {!c.pending?'Ficha existente':c.restricted?'Revisar condiciones de manejo':c.conflict?'Pesos contradictorios':eligible(c)?'Verificar compatibilidad del empaque':'Pendiente de perfil compatible'}</span></label>)}</div>
   <label className="block">Respaldo de los pesos y la selección<input className={field} required minLength={8} maxLength={2000} value={evidence} onChange={e=>setEvidence(e.target.value)} placeholder="Documento o comprobación que cubre estas presentaciones"/></label>
   <label className="flex gap-2"><input type="checkbox" required key={profileId+source+selected.join(',')+evidence}/> Confirmo que los pesos incluyen el envase y que estas presentaciones caben en el perfil seleccionado.</label>
   <button disabled={busy||!selected.length} className="bg-red-600 text-white rounded-xl p-3 disabled:opacity-50">Aplicar a las referencias seleccionadas</button>
  </form>
 </section>;
}
