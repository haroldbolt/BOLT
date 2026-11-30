import { useEffect, useMemo, useState } from 'react';
import { MapPin, Download, RotateCcw, CalendarDays, Layers, Route } from 'lucide-react';
import { DEFAULT_SCENARIO, HUBS, SLA, STEP, YEARS, directRadius, evaluate, excluded, geography, localityAllocation, network, overhead, territories, type Candidate, type FeatureCollection, type Position, type Ring, type Scenario, type Territory } from './expansionModel';
import './expansionPlanner.css';

type Data = ReturnType<typeof geography> & { localities:Territory[]; urban:Territory[] };
type Result = ReturnType<typeof evaluate>;
type View = 'map'|'locality'|'sites'|'plan';
type Allocation = ReturnType<typeof localityAllocation>;
const HUB_COLORS=['#0d9488','#2563eb','#9333ea','#a16207','#db2777','#4f46e5','#0891b2','#65a30d','#475569','#7c3aed'];
const fmt=(n:number,digits=0)=>n.toLocaleString('es-CO',{maximumFractionDigits:digits,minimumFractionDigits:digits});
const yearLimit=(year:number,retain:boolean)=>year===2026&&!retain?2:YEARS.find(x=>x.year===year)!.limit;
const color=(minutes:number)=>minutes<=25?'#39b987':minutes<=30?'#f4ba57':'#e66b6b';
function downloadSites(hubs:Candidate[],result:Result,sequence:Candidate[],retain:boolean) {
  const quote=(v:unknown)=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const rows=[['ID','Sector','Localidad cartográfica','Dirección de referencia','Latitud','Longitud','Estado','Año propuesto','Celdas cubiertas asignadas','Validación']];
  hubs.forEach(h=>rows.push([h.id,h.name,h.actualLocality||h.locality,h.address,String(h.lat),String(h.lng),h.existing?'Registrada':'Candidata',
    String(YEARS.find(y=>sequence.indexOf(h)<yearLimit(y.year,retain))?.year??''),String(result.load[h.id]||0),
    h.existing?'Registro BOLT':h.reference?'Referencia de dirección, no predio aprobado':'Coordenada aproximada; geocodificar']));
  const url=URL.createObjectURL(new Blob(['\ufeff'+rows.map(r=>r.map(quote).join(';')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download='bolt-expansion-turbo-escenario.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function Map3D({data,hubs,result,selected,setSelected,locality,allocation}:{data:Data;hubs:Candidate[];result:Result;selected:string;setSelected:(id:string)=>void;locality?:string;allocation?:Allocation}) {
  const [yaw,setYaw]=useState(-22),[pitch,setPitch]=useState(44),[zoom,setZoom]=useState(1);
  const [layer,setLayer]=useState(true),[allocationLayer,setAllocationLayer]=useState(false);
  const mapHubs=allocation?.relevant||hubs;
  const mapPoints=allocation?.points||result.points;
  const mapLoad=allocation?.load||result.load;
  const hubColor=(id?:string)=>id?HUB_COLORS[Math.max(0,mapHubs.findIndex(h=>h.id===id))%HUB_COLORS.length]:'#94a3b8';
  const frame=useMemo(()=>{
    if(!locality||!allocation?.points.length)return {lat:4.675,lng:-74.12,scale:17};
    const pts=[...allocation.points,...allocation.relevant];
    const minLat=Math.min(...pts.map(p=>p.lat))-STEP/2,maxLat=Math.max(...pts.map(p=>p.lat))+STEP/2;
    const minLng=Math.min(...pts.map(p=>p.lng))-STEP/2,maxLng=Math.max(...pts.map(p=>p.lng))+STEP/2;
    const diagonal=Math.hypot(maxLat-minLat,maxLng-minLng)*111.195;
    return {lat:(minLat+maxLat)/2,lng:(minLng+maxLng)/2,scale:Math.min(95,440/Math.max(1,diagonal))};
  },[locality,allocation]);
  const project=useMemo(()=>{
    const a=yaw*Math.PI/180,t=pitch*Math.PI/180,scale=frame.scale*zoom;
    return (lng:number,lat:number,z=0):[number,number]=>{
      const x=(lng-frame.lng)*111.195,y=(lat-frame.lat)*111.195;
      return [450+scale*(x*Math.cos(a)-y*Math.sin(a)),325-scale*(x*Math.sin(a)+y*Math.cos(a))*Math.cos(t)-z*Math.sin(t)];
    };
  },[yaw,pitch,zoom,frame]);
  const ringPath=(ring:Ring)=>{
    if(!ring.length)return '';
    const stride=Math.max(1,Math.floor(ring.length/180));
    const coords=ring.filter((_,i)=>i%stride===0||i===ring.length-1);
    return coords.map(([x,y],i)=>{const [px,py]=project(x,y);return (i?'L':'M')+px.toFixed(1)+' '+py.toFixed(1);}).join(' ')+' Z';
  };
  const pathFor=(a:Territory)=>a.polygons.map(p=>p.map(ringPath).join(' ')).join(' ');
  const paths=useMemo(()=>({urban:data.urban.map(pathFor),local:data.localities.map(a=>({name:a.name,d:pathFor(a)}))}),[data,project]);
  const cellPolygon=(p:Position)=>[[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,y])=>project(p.lng+x*STEP*.47,p.lat+y*STEP*.47).join(',')).join(' ');
  const max=Math.max(1,...Object.values(mapLoad));
  const north=project(-74.12,4.695),origin=project(-74.12,4.675);
  const dx=north[0]-origin[0],dy=north[1]-origin[1],norm=Math.hypot(dx,dy)||1;
  const sorted=[...mapHubs].sort((a,b)=>project(a.lng,a.lat)[1]-project(b.lng,b.lat)[1]);
  return <section className="ba-panel exp-map">
    <div className="exp-map-controls">
      <label>Rotación <input type="range" min="-180" max="180" value={yaw} onChange={e=>setYaw(+e.target.value)}/></label>
      <label>Inclinación <input type="range" min="0" max="65" value={pitch} onChange={e=>setPitch(+e.target.value)}/></label>
      <label>Zoom <input type="range" min=".65" max="1.65" step=".05" value={zoom} onChange={e=>setZoom(+e.target.value)}/></label>
      <label className="exp-check"><input type="checkbox" checked={layer} onChange={e=>setLayer(e.target.checked)}/> Cobertura</label>
      <label className="exp-check"><input type="checkbox" checked={allocationLayer} onChange={e=>setAllocationLayer(e.target.checked)}/> Polígonos de reparto por bodega (malla)</label>
      <button className="ba-btn ba-btn-secondary" type="button" onClick={()=>{setYaw(-22);setPitch(44);setZoom(1);}}><RotateCcw size={16}/> Restablecer</button>
    </div>
    <svg className="exp-svg" viewBox="0 0 900 650" role="group" aria-label="Mapa geográfico tridimensional de cobertura Turbo simulada">
      <defs><clipPath id="exp-urban-clip">{paths.urban.map((d,i)=><path key={i} d={d} clipRule="evenodd"/>)}</clipPath></defs>
      <rect width="900" height="650" fill="#e8edf1"/>
      <g fill="#cbd5e1" stroke="#9aa8ba" strokeWidth=".8">{paths.urban.map((d,i)=><path key={i} d={d} fillRule="evenodd"/>)}</g>
      <g clipPath="url(#exp-urban-clip)">{paths.local.map(({name,d})=><path key={name} d={d} fill={excluded(name)?'#c9a5ad':locality&&name!==locality?'#edf0f4':'#dce4eb'} fillRule="evenodd" stroke={name===locality?'#0f766e':'#718096'} strokeWidth={name===locality?2.5:1.1}/> )}</g>
      {layer&&<g opacity=".8" clipPath="url(#exp-urban-clip)">{mapPoints.map((p,i)=><polygon key={i} points={cellPolygon(p)} fill={allocationLayer&&p.minutes<=SLA?hubColor(p.hub):color(p.minutes)}><title>{p.locality} · {Number.isFinite(p.minutes)?fmt(p.minutes,1)+' min':'Sin bodega'} · {p.hub||'Sin asignación'}</title></polygon>)}</g>}
      <g clipPath="url(#exp-urban-clip)" fill="none" stroke="#64748b" strokeWidth=".8" opacity=".6">{paths.local.map(({name,d})=><path key={name} d={d}/>)}</g>
      {sorted.map(h=>{
        const z=16+64*(mapLoad[h.id]||0)/max;
        const corners=[[-.002,-.002],[.002,-.002],[.002,.002],[-.002,.002]];
        const base=corners.map(([x,y])=>project(h.lng+x,h.lat+y)),top=corners.map(([x,y])=>project(h.lng+x,h.lat+y,z));
        const poly=(p:number[][])=>p.map(v=>v.join(',')).join(' ');
        const [cx,cy]=project(h.lng,h.lat,z),active=h.id===selected,fill=allocationLayer?hubColor(h.id):h.existing?'#2563eb':'#0f766e';
        return <g key={h.id} tabIndex={0} role="button" aria-label={h.name+' · '+(h.existing?'registrada':'propuesta')} aria-pressed={active}
          onClick={()=>setSelected(h.id)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();setSelected(h.id);}}} style={{cursor:'pointer'}}>
          <title>{h.name} · {h.address}</title>
          {corners.map((_,i)=><polygon key={i} points={poly([base[i],base[(i+1)%4],top[(i+1)%4],top[i]])} fill={allocationLayer?fill:i%2===0?fill:h.existing?'#1e40af':'#115e59'} stroke={active?'#f59e0b':'#ffffff'} strokeWidth={active?2:.6}/>)}
          <polygon points={poly(top)} fill={allocationLayer?fill:h.existing?'#60a5fa':'#5eead4'} stroke={active?'#f59e0b':'white'} strokeWidth={active?2:1}/>
          <circle cx={cx} cy={cy} r="12" fill={active?'#f59e0b':fill} stroke="white" strokeWidth="1.5"/>
          <text x={cx} y={cy+3} textAnchor="middle" fontSize="8.5" fontWeight="700" fill="white">{h.id}</text>
        </g>;
      })}
      <g transform="translate(65 65)"><circle r="31" fill="white" opacity=".9"/><line x1="0" y1="0" x2={dx/norm*23} y2={dy/norm*23} stroke="#334155" strokeWidth="3"/><text x={dx/norm*38} y={dy/norm*38+4} fontSize="13" textAnchor="middle" fontWeight="bold" fill="#334155">N</text></g>
      <text x="22" y="625" fontSize="12" fill="#475569">{locality||'Bogotá'} · suelo urbano oficial · extrusión por celdas asignadas</text>
    </svg>
    <div className="exp-legend">{!allocationLayer&&<><span><i style={{background:'#2563eb'}}/> Sede registrada</span><span><i style={{background:'#0f766e'}}/> Candidata</span><span><i style={{background:'#39b987'}}/> ≤25 min</span></>}<span><i style={{background:'#f4ba57'}}/> 25–30 min</span><span><i style={{background:'#e66b6b'}}/> &gt;30 min</span><span><i style={{background:'#c9a5ad'}}/> Usme excluido (Sumapaz fuera del área urbana visible)</span></div>
    {allocationLayer&&<div className="exp-legend exp-assignment-legend">{mapHubs.map(h=><span key={h.id}><i style={{background:hubColor(h.id)}}/>{h.id} · {h.name}</span>)}<span><i style={{background:'#e66b6b'}}/> &gt;30 min</span><span><i style={{background:'#f4ba57'}}/> 25–30 min</span></div>}
    <p className="exp-small">Cartografía Catastro Distrital / IDECA y SDP, snapshots de BOLT del 6 de noviembre de 2026. Malla de ~670 m; cobertura por punto central, no isócronas viales. Las alturas representan celdas asignadas dentro del SLA, no densidad de clientes ni elevación real.</p>
  </section>;
}
const gates:Record<number,string>={2026:'Medir la operación base por franja horaria, peso, proveedor y sede; levantar demanda por sector.',2027:'Consolidar la operación y abrir por tandas; validar asignación de repartidores, demanda pagada y stock de alta rotación.',2028:'Completar huecos prioritarios. Definir reposición central, nivel de servicio y costo por pedido de cada microbodega.',2029:'Densificar zonas de baja cobertura o sobrecarga. Evaluar duplicación solo donde haya demanda y ocupación sostenida.',2030:'Cerrar brechas restantes; reoptimizar con tiempos reales, demanda geográfica, restricciones de predios y rentabilidad.'};
export function ExpansionPlanner() {
  const [data,setData]=useState<Data|null>(null),[error,setError]=useState('');
  const [scenario,setScenario]=useState<Scenario>({...DEFAULT_SCENARIO}),[year,setYear]=useState(2030),[retain,setRetain]=useState(true);
  const [locality,setLocality]=useState('Kennedy');
  const [view,setView]=useState<View>('map'),[selected,setSelected]=useState('K01'),[filter,setFilter]=useState(''),[alternatives,setAlternatives]=useState(false);
  useEffect(()=>{
    let canceled=false;
    Promise.all([import('../../data/geography/localities.json'),import('../../data/geography/urban-soil.json')]).then(([l,u])=>{
      if(canceled)return;
      const localities=territories(l.default as unknown as FeatureCollection),urban=territories(u.default as unknown as FeatureCollection);
      const g=geography(localities,urban);
      if(localities.length!==20||!g.cells.length)throw new Error('Cartografía incompleta.');
      setLocality(localities.find(l=>l.name.trim().toLowerCase()==='kennedy')?.name||localities.find(l=>!excluded(l.name))!.name);
      setData({...g,localities,urban});
    }).catch(()=>{if(!canceled)setError('No fue posible cargar la cartografía oficial. No se estimará cobertura sin ella.');});
    return()=>{canceled=true;};
  },[]);
  const sequence=useMemo(()=>data?network(data.cells,data.candidates,scenario,retain):[],[data,scenario,retain]);
  const hubs=useMemo(()=>sequence.slice(0,yearLimit(year,retain)),[sequence,year,retain]);
  const result=useMemo(()=>data?evaluate(data.cells,hubs,scenario):null,[data,hubs,scenario]);
  const plan=useMemo(()=>data?YEARS.map(y=>({...y,hubs:sequence.slice(0,yearLimit(y.year,retain)),result:evaluate(data.cells,sequence.slice(0,yearLimit(y.year,retain)),scenario)})):[],[data,sequence,scenario,retain]);
  const visible=useMemo(()=> (alternatives?(data?.candidates||[]):hubs).filter(h=>[h.id,h.name,h.address,h.locality,h.actualLocality||''].join(' ').toLowerCase().includes(filter.toLowerCase())),[data,hubs,alternatives,filter]);
  const allocation=useMemo(()=>result?localityAllocation(result,hubs,locality):null,[result,hubs,locality]);
  const mapHubs=view==='locality'?(allocation?.relevant||[]):hubs;
  const focus=mapHubs.find(h=>h.id===selected)||mapHubs[0];
  const openLocality=(name:string)=>{setLocality(name);setSelected('');setView('locality');};
  const update=(key:keyof Scenario,value:number)=>setScenario(s=>({...s,[key]:value}));
  return <div className="exp-root">
    <header className="ba-page-heading"><div><h1>Expansión Turbo · Bogotá</h1><p>Laboratorio estratégico 2027–2030 · 18 localidades urbanas objetivo · solo planificación</p></div></header>
    <div className="exp-banner"><strong>Escenario preliminar, no operación.</strong> No activa nuevas sedes, no modifica tarifas, pedidos ni coberturas de clientes. Usme y Sumapaz excluidos únicamente de este proyecto Turbo; los servicios existentes permanecen intactos.</div>
    <div className="exp-nav" role="group" aria-label="Vistas de expansión">
      {([['map','Mapa 3D',Layers],['locality','Mapa por localidad',MapPin],['sites','Ubicaciones',MapPin],['plan','Plan 2027–2030',CalendarDays]] as const).map(([id,label,Icon])=><button key={id} type="button" aria-pressed={view===id} className={'ba-btn '+(view===id?'exp-active':'ba-btn-secondary')} onClick={()=>setView(id)}><Icon size={18}/>{label}</button>)}
    </div>
    <section className="ba-panel exp-scenario">
      <div className="exp-between"><div><h2>Escenario de entrega ≤ 25 min</h2><p className="exp-small">ETA = tiempos fijos + distancia directa × factor vial / velocidad. No usa tráfico ni disponibilidad en tiempo real.</p></div><button className="ba-btn ba-btn-secondary" onClick={()=>{setScenario({...DEFAULT_SCENARIO});setRetain(true);setYear(2030);}} type="button"><RotateCcw size={16}/> Escenario base</button></div>
      <div className="exp-controls">
        <label>Velocidad efectiva <strong>{scenario.speed} km/h</strong><input type="range" min="12" max="30" step="1" value={scenario.speed} onChange={e=>update('speed',+e.target.value)}/></label>
        <label>Factor vial <strong>{fmt(scenario.detour,2)}×</strong><input type="range" min="1.15" max="1.8" step=".05" value={scenario.detour} onChange={e=>update('detour',+e.target.value)}/></label>
        <label>Alistamiento <strong>{scenario.prep} min</strong><input type="range" min="3" max="10" value={scenario.prep} onChange={e=>update('prep',+e.target.value)}/></label>
        <label>Asignación / recogida <strong>{scenario.dispatch} min</strong><input type="range" min="1" max="8" value={scenario.dispatch} onChange={e=>update('dispatch',+e.target.value)}/></label>
        <label>Portería <strong>{scenario.handoff} min</strong><input type="range" min="1" max="5" value={scenario.handoff} onChange={e=>update('handoff',+e.target.value)}/></label>
        <label>Colchón <strong>{scenario.buffer} min</strong><input type="range" min="1" max="5" value={scenario.buffer} onChange={e=>update('buffer',+e.target.value)}/></label>
      </div>
      <label className="exp-check"><input type="checkbox" checked={retain} onChange={e=>setRetain(e.target.checked)}/> Conservar Kennedy Abastos en el escenario (desmarcar para simular reemplazo)</label>
      <p className="exp-small">Tiempo fijo {overhead(scenario)} min · trayecto disponible {Math.max(0,SLA-overhead(scenario))} min · radio directo teórico {fmt(directRadius(scenario),2)} km. Velocidades y factores son supuestos ajustables.</p>
    </section>
    {error&&<p className="ba-error" role="alert">{error}</p>}
    {!data&&!error&&<p className="ba-loading" role="status">Preparando polígonos y malla urbana…</p>}
    {data&&result&&<>
      <div className="exp-year" role="group" aria-label="Año del escenario">{YEARS.map(y=><button type="button" key={y.year} aria-pressed={year===y.year} className={'ba-btn '+(year===y.year?'exp-active':'ba-btn-secondary')} onClick={()=>{setYear(y.year);setSelected('');}}>{y.year} · {Math.min(sequence.length,yearLimit(y.year,retain))}</button>)}</div>
      <div className="exp-metrics">
        <div><span>Nodos del escenario</span><strong>{hubs.length}</strong><small>{hubs.filter(h=>h.existing).length} registrados / {hubs.filter(h=>!h.existing).length} candidatos</small></div>
        <div><span>Área urbana muestreada ≤25 min</span><strong>{fmt(result.percent,1)}%</strong><small>{result.covered} de {result.total} celdas</small></div>
        <div><span>Fuera de 25 min</span><strong>{result.total-result.covered}</strong><small>Celdas; no equivalen a hogares</small></div>
        <div><span>Localidades con muestras</span><strong>{result.locality.length}/18</strong><small>Sin Usme ni Sumapaz</small></div>
      </div>
      {result.locality.length!==18&&<p className="ba-info">La malla no representa las 18 localidades objetivo. Revisar geometría y resolución antes de interpretar porcentajes.</p>}
      {view==='map'&&<><Map3D data={data} hubs={hubs} result={result} selected={focus?.id||''} setSelected={setSelected}/>{focus&&<section className="ba-panel exp-focus"><h2>{focus.id} · {focus.name}</h2><p>{focus.address} · {focus.actualLocality||focus.locality} · Bogotá D.C.</p><p>{focus.existing?'Sede registrada en configuración BOLT':focus.reference?'Dirección de referencia; disponibilidad del predio sin verificar':'Ubicación y dirección tentativas; requieren geocodificación y visita'} · {result.load[focus.id]||0} celdas asignadas ≤25 min</p><a className="ba-btn ba-btn-secondary" href={'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(focus.lat+','+focus.lng)} target="_blank" rel="noopener noreferrer"><MapPin size={16}/> Ver punto en Google Maps</a></section>}</>}
      {view==='locality'&&allocation&&<>
        <section className="ba-panel exp-locality-picker">
          <div className="exp-between"><div><h2>Mapa por localidad · {year}</h2><p className="exp-small">Selecciona una localidad. El mapa enfoca su suelo urbano y conserva las asignaciones de la red completa, incluso desde otras localidades.</p></div><label>Localidad <select value={locality} onChange={e=>openLocality(e.target.value)}>{data.localities.filter(l=>!excluded(l.name)).sort((a,b)=>a.name.localeCompare(b.name,'es')).map(l=><option value={l.name} key={l.name}>{l.name}</option>)}</select></label></div>
          <div className="exp-locality-buttons">{data.localities.filter(l=>!excluded(l.name)).sort((a,b)=>a.name.localeCompare(b.name,'es')).map(l=><button type="button" key={l.name} aria-pressed={locality===l.name} className={'ba-btn '+(locality===l.name?'exp-active':'ba-btn-secondary')} onClick={()=>openLocality(l.name)}>{l.name}</button>)}</div>
          <p className="exp-small">Usme y Sumapaz excluidos del proyecto de expansión Turbo.</p>
        </section>
        <div className="exp-metrics">
          <div><span>Bodegas dentro de {locality}</span><strong>{allocation.inside.length}</strong><small>{allocation.inside.filter(h=>h.existing).length} registradas · {allocation.inside.filter(h=>!h.existing).length} propuestas</small></div>
          <div><span>Apoyo de localidades vecinas</span><strong>{allocation.external.length}</strong><small>Bodegas con celdas asignadas ≤25 min</small></div>
          <div><span>Área muestreada ≤25 min</span><strong>{allocation.total?fmt(allocation.percent,1)+'%':'Sin muestras'}</strong><small>{allocation.covered} de {allocation.total} celdas</small></div>
          <div><span>Fuera de 25 min</span><strong>{allocation.total-allocation.covered}</strong><small>Celdas, no hogares</small></div>
        </div>
        <Map3D key={locality} data={data} hubs={hubs} result={result} selected={focus?.id||''} setSelected={setSelected} locality={locality} allocation={allocation}/>
        <section className="ba-panel"><h2>Bodegas y polígonos de reparto · {locality}</h2><p className="exp-small">Se muestran tanto los nodos físicos de esta localidad como las bodegas vecinas que sirven alguna celda en ≤25 minutos. Las zonas de reparto son asignaciones de la malla, no rutas verificadas.</p>
          {!allocation.relevant.length&&<p>No hay bodegas internas ni apoyo dentro de 25 minutos en este escenario.</p>}
          <div className="exp-table-wrap"><table className="exp-table"><thead><tr><th>Sector</th><th>Localidad de la bodega</th><th>Dirección tentativa</th><th>Año</th><th>Celdas asignadas ≤25 min</th></tr></thead><tbody>{allocation.relevant.map(h=><tr key={h.id}>
            <td><button type="button" className={'ba-btn '+(focus?.id===h.id?'exp-active':'ba-btn-secondary')} onClick={()=>setSelected(h.id)}>{h.id} · {h.name}</button><small>{h.existing?'Registrada':'Propuesta · verificar predio'}</small></td>
            <td>{h.actualLocality||h.locality}<small>{h.actualLocality===locality?'Interna':'Apoyo externo'}</small></td>
            <td><a href={'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(h.lat+','+h.lng)} target="_blank" rel="noopener noreferrer">{h.address}</a></td>
            <td>{YEARS.find(y=>sequence.indexOf(h)<yearLimit(y.year,retain))?.year||'—'}</td><td>{allocation.load[h.id]||0}</td></tr>)}</tbody></table></div>
          {focus&&<p className="exp-small">Seleccionada: {focus.name} · {focus.lat.toFixed(5)}, {focus.lng.toFixed(5)} · {allocation.load[focus.id]||0} celdas cubiertas en {locality}.</p>}
        </section>
        <section className="ba-panel"><h2>Evolución por localidad 2026–2030</h2><div className="exp-roadmap">{plan.map(p=>{const a=localityAllocation(p.result,p.hubs,locality);return <article key={p.year}><div><strong>{p.year}</strong><span>{a.inside.length} internas · {a.external.length} de apoyo · {a.total?fmt(a.percent,1)+'% estimado':'Sin muestras'}</span></div><div className="exp-progress"><i style={{width:a.percent+'%'}}/></div><button type="button" className="ba-btn ba-btn-secondary" onClick={()=>{setYear(p.year);setSelected('');}}>Ver mapa {p.year}</button></article>;})}</div></section>
      </>}
      {view==='sites'&&<section className="ba-panel">
        <div className="exp-between"><div><h2>Ubicaciones y direcciones de referencia</h2><p className="exp-small">La localidad geométrica prevalece sobre el nombre tentativo del sector; ningún predio nuevo está verificado.</p></div><button className="ba-btn ba-btn-secondary" type="button" onClick={()=>downloadSites(hubs,result,sequence,retain)}><Download size={16}/> Exportar escenario CSV</button></div>
        <div className="exp-between"><input className="exp-search" type="search" placeholder="Buscar sector, dirección o ID" value={filter} onChange={e=>setFilter(e.target.value)}/><label className="exp-check"><input type="checkbox" checked={alternatives} onChange={e=>setAlternatives(e.target.checked)}/> Mostrar las {HUBS.length} alternativas</label></div>
        <div className="exp-table-wrap"><table className="exp-table"><thead><tr><th>ID / sector</th><th>Localidad</th><th>Referencia de dirección</th><th>Año</th><th>Celdas ≤25</th><th>Estado</th></tr></thead><tbody>{visible.map(h=>{
          const ix=sequence.findIndex(x=>x.id===h.id),opening=ix<0?undefined:YEARS.find(y=>ix<yearLimit(y.year,retain))?.year;
          return <tr key={h.id}><td><strong>{h.id} · {h.name}</strong><small>{h.lat.toFixed(5)}, {h.lng.toFixed(5)}</small></td><td>{h.actualLocality||'Fuera de suelo urbano / verificar'}{h.actualLocality&&h.actualLocality.toLowerCase()!==h.locality.toLowerCase()&&<small>Sector declarado: {h.locality}</small>}</td><td><a href={'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(h.lat+','+h.lng)} target="_blank" rel="noopener noreferrer">{h.address}</a></td><td>{opening||'Reserva'}</td><td>{result.load[h.id]||0}</td><td>{h.existing?'Registrada':!h.actualLocality||excluded(h.actualLocality)?'Descartada por geometría':h.reference?'Referencia, no predio':'Pin preliminar'}</td></tr>;
        })}</tbody></table></div>
      </section>}
      {view==='plan'&&<section className="ba-panel"><h2>Hoja de ruta condicional</h2><p className="exp-small">Metas máximas de nodos, no presupuesto ni fechas aprobadas. La secuencia codificada minimiza de forma heurística distancia y penalización de celdas sin SLA. Cada apertura se valida antes de comprometer capital.</p>
        <div className="exp-roadmap">{plan.map((p,i)=><article key={p.year}><div><strong>{p.year}</strong><span>{p.hubs.length} nodos · {fmt(p.result.percent,1)}% área estimada</span></div><p>{gates[p.year]}</p><small>{p.hubs.slice(i?plan[i-1].hubs.length:0).map(h=>h.name).join(' · ')||'Sin nuevas ubicaciones'}</small></article>)}</div>
        <h3>Puertas de inversión por sede (propuestas)</h3><ul className="exp-gates"><li>Geocodificar predio, verificar uso de suelo, ingreso, arriendo, seguridad y accesos viales.</li><li>Medir rutas en hora pico, noche y fin de semana, incluyendo despacho y portería; aprobar al menos 95% de pedidos piloto dentro de 25 min.</li><li>Confirmar disponibilidad y capacidad con cada proveedor logístico, peso de bultos y capacidad de respaldo.</li><li>Validar pedidos suficientes para el punto de equilibrio, contribución positiva por pedido y capacidad de inventario.</li><li>Repetir el modelo con demanda real por celda y tiempos p95; no abrir por porcentaje de área únicamente.</li></ul>
      </section>}
      <section className="ba-panel"><h2>Cobertura simulada por localidad · {year}</h2><p className="exp-small">Porcentaje del área urbana muestreada, no porcentaje de población ni promesa comercial.</p><div className="exp-localities">{result.locality.map(l=><button type="button" key={l.name} className="exp-local exp-local-card" onClick={()=>openLocality(l.name)} aria-label={'Ver mapa de '+l.name}><div><span>{l.name}</span><strong>{fmt(100*l.covered/l.total,1)}%</strong></div><div className="exp-progress"><i style={{width:(100*l.covered/l.total)+'%'}}/></div><small>{l.covered}/{l.total} celdas · Ver mapa</small></button>)}</div></section>
      <p className="exp-small"><Route size={15} style={{display:'inline'}}/> Modelo exploratorio: celdas uniformes, sin demanda medida. Cruces, pendientes, vías cortadas, tráfico y restricciones de terceros requieren rutas reales. La selección no garantiza cobertura del 100% ni una solución óptima global. Fuente de referencia de movilidad: <a href="https://observatorio.movilidadbogota.gov.co/indicadores-movilidad/velocidad-promedio-para-modos" target="_blank" rel="noopener noreferrer">Observatorio de Movilidad</a>.</p>
    </>}
  </div>;
}
