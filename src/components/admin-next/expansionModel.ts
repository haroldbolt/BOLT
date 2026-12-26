// Planning-only model. Never import into checkout, stock or dispatch logic.
export type Position = { lat: number; lng: number };
export type Hub = Position & { id: string; name: string; locality: string; address: string; existing?: boolean; reference?: boolean };
export type Ring = number[][];
export type FeatureCollection = { features: { properties: { name?: string }; geometry: { type: string; coordinates: unknown } }[] };
export type Territory = { name: string; polygons: Ring[][] };
export type Cell = Position & { locality: string };
export type Scenario = { speed: number; detour: number; prep: number; dispatch: number; handoff: number; buffer: number };
export const DEFAULT_SCENARIO: Scenario = { speed: 20, detour: 1.35, prep: 6, dispatch: 3, handoff: 2, buffer: 2 };
export const SLA = 25;
export const STEP = .006;
export const BOUNDS = { minLat: 4.50, maxLat: 4.85, minLng: -74.25, maxLng: -73.99 };
export const YEARS = [{year:2026,limit:3},{year:2027,limit:10},{year:2028,limit:15},{year:2029,limit:20},{year:2030,limit:25}];
export const excluded = (name: string) => ['usme','sumapaz'].includes(name.trim().toLowerCase());
const hub = (id:string,name:string,locality:string,address:string,lat:number,lng:number,existing=false,reference=false):Hub => ({id,name,locality,address,lat,lng,existing,reference});
export const HUBS: Hub[] = [
  hub('K01','Kennedy · Abastos','Kennedy','Carrera 79A #2-05',4.6320297,-74.1516306,true,true),
  hub('E01','Álamos','Engativá','Calle 72 #97A-18',4.7026365,-74.1149105,true,true),
  hub('S01','Suba · Pinar','Suba','Carrera 107 #143-31',4.747154,-74.098137,true,true),
  hub('K02','Castilla','Kennedy','Av. Boyacá con Calle 8',4.642,-74.130),
  hub('K03','Patio Bonito','Kennedy','Av. Ciudad de Cali con Av. Villavicencio',4.638,-74.165),
  hub('K04','Tintal','Kennedy','Av. Ciudad de Cali con Av. Américas',4.647,-74.160),
  hub('K05','Timiza','Kennedy','Carrera 78 con Calle 40 Sur',4.610,-74.153),
  hub('K06','Américas / Marsella','Kennedy','Av. Américas con Av. Boyacá',4.631,-74.133),
  hub('B01','Bosa Central','Bosa','Carrera 80 con Calle 65 Sur',4.602,-74.183),
  hub('B02','Bosa El Recreo','Bosa','Calle 69 Sur con Carrera 100',4.627,-74.194),
  hub('B03','Bosa El Porvenir','Bosa','Av. Tintal con Calle 54 Sur',4.639,-74.182),
  hub('F01','Fontibón Centro','Fontibón','Calle 17 #99-42 (referencia de sede retirada)',4.675,-74.148),
  hub('F02','Modelia','Fontibón','Av. La Esperanza con Carrera 75',4.666,-74.115),
  hub('F03','Hayuelos','Fontibón','Av. Ciudad de Cali con Calle 20',4.660,-74.136),
  hub('E02','Engativá Pueblo / Bolivia','Engativá','Calle 80 con Carrera 114',4.716,-74.126),
  hub('E03','Minuto de Dios / Santa Helenita','Engativá','Calle 80 con Carrera 80',4.702,-74.091),
  hub('E04','Normandía / Las Ferias','Engativá','Av. Boyacá con Calle 63',4.674,-74.104),
  hub('S02','Tibabuyes','Suba','Calle 139 con Carrera 140',4.738,-74.122),
  hub('S03','Rincón / Niza occidental','Suba','Av. Suba con Av. Ciudad de Cali',4.729,-74.096),
  hub('S04','Colina Campestre','Suba','Av. Boyacá con Calle 153',4.744,-74.066),
  hub('S05','Britalia / Guaymaral urbano','Suba','Autopista Norte con Calle 183 (costado occidental)',4.768,-74.049),
  hub('U01','Cedritos','Usaquén','Calle 150 #16-56 (referencia geocodificada)',4.731531,-74.041785,false,true),
  hub('U02','Toberín / San Cristóbal Norte','Usaquén','Calle 163 con Carrera 19',4.746,-74.044),
  hub('U03','Verbenal / El Codito','Usaquén','Calle 187 con Carrera 8',4.774,-74.032),
  hub('U04','Santa Bárbara / Usaquén','Usaquén','Carrera 6 #118-05 (referencia geocodificada)',4.694713,-74.03077,false,true),
  hub('U05','Norte · sede en evaluación','Usaquén','Calle 172A #22A-39 (por verificar)',4.758,-74.046),
  hub('C01','Chicó / Virrey','Chapinero','Calle 85 con Carrera 15',4.670,-74.055),
  hub('C02','Chapinero central','Chapinero','Carrera 7 #53-20 (referencia geocodificada)',4.639695,-74.062916,false,true),
  hub('BU1','Doce de Octubre / Alcázares','Barrios Unidos','Calle 72 con Carrera 30',4.667,-74.078),
  hub('TE1','Galerías / Nicolás de Federmán','Teusaquillo','Calle 53 con Carrera 30',4.642,-74.085),
  hub('TE2','Ciudad Salitre oriental','Teusaquillo','Av. La Esperanza con Carrera 50',4.646,-74.105),
  hub('PA1','Puente Aranda / Galán','Puente Aranda','Av. Carrera 50 con Calle 3',4.618,-74.109),
  hub('PA2','Zona industrial / Centro Occidente','Puente Aranda','Av. Carrera 50 con Calle 13',4.630,-74.111),
  hub('CE1','Centro / Las Nieves','Santa Fe','Carrera 7 #22-79 (referencia geocodificada)',4.608881,-74.070672,false,true),
  hub('CE2','Centro histórico / San Victorino','Los Mártires','Calle 11 #15-53 (referencia de sede retirada)',4.6028,-74.0754,false,true),
  hub('AN1','Restrepo','Antonio Nariño','Av. Primero de Mayo con Carrera 24',4.592,-74.102),
  hub('SC1','20 de Julio / San Blas','San Cristóbal','Carrera 6 con Calle 27 Sur',4.570,-74.092),
  hub('SC2','La Victoria / Juan Rey','San Cristóbal','Carrera 3 Este con Calle 37 Sur (sector La Victoria)',4.559,-74.080),
  hub('RU1','Quiroga / Olaya','Rafael Uribe Uribe','Calle 36 Sur con Carrera 24',4.579,-74.116),
  hub('RU2','Marruecos / Diana Turbay','Rafael Uribe Uribe','Carrera 5 con Calle 48 Sur (sector Marruecos)',4.556,-74.107),
  hub('TU1','Tunal / Venecia','Tunjuelito','Av. Boyacá con Av. Villavicencio',4.592,-74.137),
  hub('CB1','Arborizadora / Candelaria La Nueva','Ciudad Bolívar','Av. Villavicencio con Carrera 51',4.580,-74.148),
  hub('CB2','Lucero / San Francisco','Ciudad Bolívar','Carrera 18M con Calle 67 Sur (sector Lucero)',4.554,-74.146),
  hub('CB3','Perdomo / Madelena','Ciudad Bolívar','Autopista Sur con Av. Villavicencio',4.596,-74.163),
];
export function territories(data:FeatureCollection): Territory[] {
  return data.features.flatMap(f => {
    const g=f.geometry; const polygons=g.type==='Polygon'?[g.coordinates as Ring[]]:g.type==='MultiPolygon'?g.coordinates as Ring[][]:[];
    return polygons.length?[{name:f.properties.name || 'Suelo urbano',polygons}]:[];
  });
}
type PreparedRing = { ring:Ring; minX:number; maxX:number; minY:number; maxY:number };
type Prepared = { name:string; polygons: PreparedRing[][] };
function prepare(areas:Territory[]):Prepared[] {
  return areas.map(a=>({name:a.name,polygons:a.polygons.map(p=>p.map(ring=>{
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    for(const [x,y] of ring){minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);}
    return {ring,minX,maxX,minY,maxY};
  }))}));
}
function inRing(x:number,y:number,r:PreparedRing):boolean {
  if(x<r.minX||x>r.maxX||y<r.minY||y>r.maxY) return false;
  let inside=false;
  for(let i=0,j=r.ring.length-1;i<r.ring.length;j=i++){
    const [xi,yi]=r.ring[i], [xj,yj]=r.ring[j];
    if((yi>y)!==(yj>y) && x < (xj-xi)*(y-yi)/(yj-yi)+xi) inside=!inside;
  }
  return inside;
}
const contains=(a:Prepared,p:Position)=>a.polygons.some(([outer,...holes])=>!!outer&&inRing(p.lng,p.lat,outer)&&!holes.some(r=>inRing(p.lng,p.lat,r)));
export function geography(localities: Territory[], urban: Territory[]) {
  const l=prepare(localities), u=prepare(urban);
  const locate=(p:Position)=>u.some(a=>contains(a,p))?l.find(a=>contains(a,p))?.name:undefined;
  const cells: Cell[]=[];
  // Derive the sampling extent from the complete urban snapshot, not locality quotas.
  const outer=u.flatMap(a=>a.polygons.map(p=>p[0]).filter(Boolean));
  const bounds={minLat:Math.min(...outer.map(r=>r.minY)),maxLat:Math.max(...outer.map(r=>r.maxY)),minLng:Math.min(...outer.map(r=>r.minX)),maxLng:Math.max(...outer.map(r=>r.maxX))};
  if(!outer.length||!Object.values(bounds).every(Number.isFinite)||bounds.maxLat-bounds.minLat>1.5||bounds.maxLng-bounds.minLng>1.5)throw new Error('Unexpected urban extent');
  for(let lat=Math.floor(bounds.minLat/STEP)*STEP+STEP/2;lat<bounds.maxLat;lat+=STEP)for(let lng=Math.floor(bounds.minLng/STEP)*STEP+STEP/2;lng<bounds.maxLng;lng+=STEP){
    const locality=locate({lat,lng});
    if(locality&&!excluded(locality))cells.push({lat,lng,locality});
  }
  const candidates=HUBS.map(h=>({ ...h, actualLocality:locate(h) }));
  return {cells,candidates};
}
export type Candidate = ReturnType<typeof geography>['candidates'][number];
export function distance(a:Position,b:Position):number {
  const dy=(a.lat-b.lat)*111.195,dx=(a.lng-b.lng)*111.195*Math.cos((a.lat+b.lat)*Math.PI/360);
  return Math.hypot(dx,dy);
}
export const overhead=(s:Scenario)=>s.prep+s.dispatch+s.handoff+s.buffer;
export const eta=(km:number,s:Scenario)=>overhead(s)+60*km*s.detour/s.speed;
export const directRadius=(s:Scenario)=>Math.max(0,(SLA-overhead(s))*s.speed/(60*s.detour));
const cost=(minutes:number)=>Math.min(minutes,120)+3*Math.max(0,Math.min(minutes,120)-SLA);
export function network(cells:Cell[], candidates:Candidate[],s:Scenario,retainKennedy=true) {
  const selected=candidates.filter(h=>h.existing&&(retainKennedy||h.id!=='K01'));
  const remaining=candidates.filter(h=>!h.existing&&h.actualLocality&&!excluded(h.actualLocality));
  const best=cells.map(c=>Math.min(...selected.map(h=>eta(distance(c,h),s))));
  // Greedy facility location: each urban cell has equal weight. Penalize uncovered cells.
  // No measured demand, traffic routing, provider availability or global-optimality claims.
  while(selected.length<25&&remaining.length){
    let ix=0, gain=-Infinity;
    remaining.forEach((h,i)=>{
      const improvement=cells.reduce((sum,c,j)=>sum+Math.max(0,cost(best[j])-cost(eta(distance(c,h),s))),0);
      if(improvement>gain){gain=improvement;ix=i;}
    });
    if(gain<=0)break;
    const h=remaining.splice(ix,1)[0];selected.push(h);
    cells.forEach((c,j)=>{best[j]=Math.min(best[j],eta(distance(c,h),s));});
  }
  return selected;
}
export function evaluate(cells:Cell[],hubs:Hub[],s:Scenario) {
  const load:Record<string,number>={};
  const points=cells.map(c=>{
    let hub:Hub|undefined,minutes=Infinity;
    for(const h of hubs){const t=eta(distance(c,h),s);if(t<minutes){hub=h;minutes=t;}}
    if(hub&&minutes<=SLA)load[hub.id]=(load[hub.id]||0)+1;
    return {...c,hub:hub?.id,minutes};
  });
  const covered=points.filter(c=>c.minutes<=SLA).length;
  const locality=Array.from(new Set(cells.map(c=>c.locality))).sort().map(name=>{
    const sample=points.filter(c=>c.locality===name);return {name,total:sample.length,covered:sample.filter(c=>c.minutes<=SLA).length};
  });
  return {points,load,covered,total:cells.length,percent:cells.length?100*covered/cells.length:0,locality};
}

/** Slice the citywide allocation, rather than independently assigning each locality.
 * Hubs physically in a locality and hubs serving it across borders are distinct. */
export function localityAllocation(result: ReturnType<typeof evaluate>, hubs:Candidate[], name:string) {
  const points=result.points.filter(p=>p.locality===name);
  const load:Record<string,number>={};
  for(const p of points) if(p.hub&&p.minutes<=SLA) load[p.hub]=(load[p.hub]||0)+1;
  const covered=Object.values(load).reduce((sum,n)=>sum+n,0);
  const inside=hubs.filter(h=>h.actualLocality===name);
  const serving=hubs.filter(h=>!!load[h.id]);
  const external=serving.filter(h=>h.actualLocality!==name);
  const relevant=hubs.filter(h=>h.actualLocality===name||!!load[h.id]);
  return {points,load,covered,total:points.length,percent:points.length?100*covered/points.length:0,inside,serving,external,relevant};
}
