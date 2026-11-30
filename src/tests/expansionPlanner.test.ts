import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { DEFAULT_SCENARIO, HUBS, YEARS, directRadius, eta, evaluate, excluded, geography, localityAllocation, network, territories, type FeatureCollection } from '../components/admin-next/expansionModel';
import { WAREHOUSES } from '../data/warehouseConfig';

test('planning scenario uses total delivery time and conservatively reduces the direct radius',()=>{
  assert.equal(eta(0,DEFAULT_SCENARIO),13);
  assert.ok(Math.abs(eta(directRadius(DEFAULT_SCENARIO),DEFAULT_SCENARIO)-25)<1e-9);
  assert.ok(directRadius({...DEFAULT_SCENARIO,speed:14})<directRadius(DEFAULT_SCENARIO));
  assert.ok(directRadius({...DEFAULT_SCENARIO,prep:10})<directRadius(DEFAULT_SCENARIO));
  assert.ok(excluded(' Usme '));
  assert.ok(excluded('SUMAPAZ'));
  assert.ok(!excluded('Ciudad Bolívar'));
});

test('official urban polygons, candidate eligibility, successive phases and no operational mutations',()=>{
  const read=(name:string)=>JSON.parse(fs.readFileSync(new URL('../data/geography/'+name+'.json',import.meta.url),'utf8')) as FeatureCollection;
  const localities=territories(read('localities')),urban=territories(read('urban-soil'));
  assert.equal(localities.length,20);
  const before=JSON.stringify(WAREHOUSES);
  const {cells,candidates}=geography(localities,urban);
  assert.ok(cells.length>100);
  assert.equal(new Set(cells.map(c=>c.locality)).size,18);
  assert.ok(cells.every(c=>!excluded(c.locality)));
  assert.equal(new Set(HUBS.map(h=>h.id)).size,HUBS.length);
  const seq=network(cells,candidates,DEFAULT_SCENARIO);
  assert.ok(seq.length>3&&seq.length<=25);
  assert.deepEqual(seq.slice(0,3).map(h=>h.id),['K01','E01','S01']);
  assert.equal(new Set(seq.map(h=>h.id)).size,seq.length);
  assert.ok(seq.slice(3).every(h=>h.actualLocality&&!excluded(h.actualLocality)));
  let prev=0;
  for(const phase of YEARS){
    const result=evaluate(cells,seq.slice(0,phase.limit),DEFAULT_SCENARIO);
    assert.ok(result.covered>=prev);
    assert.equal(result.total,cells.length);
    assert.ok(result.percent>=0&&result.percent<=100);
    assert.equal(Object.values(result.load).reduce((a,b)=>a+b,0),result.covered);
    prev=result.covered;
  }
  const relocate=network(cells,candidates,DEFAULT_SCENARIO,false);
  assert.ok(!relocate.some(h=>h.id==='K01'));
  assert.equal(JSON.stringify(WAREHOUSES),before);
  console.log('Planning model only; simulated phase coverage:',YEARS.map(y=>({year:y.year,sites:seq.slice(0,y.limit).map(h=>h.id),percent:evaluate(cells,seq.slice(0,y.limit),DEFAULT_SCENARIO).percent})));
});

test('locality map preserves citywide assignments and counts neighboring hubs separately',()=>{
  const hubs=[
    {...HUBS[0],actualLocality:'Kennedy'},
    {...HUBS[1],actualLocality:'Engativá'},
  ];
  const cells=[
    {lat:hubs[0].lat,lng:hubs[0].lng,locality:'Kennedy'},
    {lat:hubs[1].lat,lng:hubs[1].lng,locality:'Kennedy'},
    {lat:4.50,lng:-74.05,locality:'Kennedy'},
    {lat:hubs[1].lat,lng:hubs[1].lng,locality:'Engativá'},
  ];
  const result=evaluate(cells,hubs,DEFAULT_SCENARIO);
  const a=localityAllocation(result,hubs,'Kennedy');
  assert.equal(a.total,3);
  assert.equal(a.covered,2);
  assert.deepEqual(a.inside.map(h=>h.id),[hubs[0].id]);
  assert.deepEqual(a.external.map(h=>h.id),[hubs[1].id]);
  assert.deepEqual(a.load,{[hubs[0].id]:1,[hubs[1].id]:1});
  assert.equal(a.points[2].minutes>25,true);
  assert.equal(localityAllocation(result,hubs,'Usme').total,0);
  assert.equal(result.load[hubs[1].id],2);
});
