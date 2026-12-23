import { coverageMunicipality } from '../data/coverageConfig';
import { validDestinationCoordinates } from './addressGeography';
import type { AddressSearchResult } from './addressSearch';
import { enrichDestination } from './serverGeography';
import { haversine } from './deliveryService';

const service = 'https://serviciosgis.catastrobogota.gov.co/arcgis/rest/services/catastro/placadomiciliaria/MapServer/0/query';
const roadTypes: Record<string, string> = {
  CALLE: 'CL', CL: 'CL', CLL: 'CL', CARRERA: 'KR', KR: 'KR', CRA: 'KR', CR: 'KR',
  TRANSVERSAL: 'TV', TRV: 'TV', TV: 'TV', DIAGONAL: 'DG', DG: 'DG',
  'AVENIDA CARRERA': 'AK', 'AV CARRERA': 'AK', 'AV CRA': 'AK', AK: 'AK',
  'AVENIDA CALLE': 'AC', 'AV CALLE': 'AC', 'AV CL': 'AC', AC: 'AC',
};
const roadLabels: Record<string, string> = {
  CL: 'Calle', KR: 'Carrera', TV: 'Transversal', DG: 'Diagonal', AK: 'Avenida Carrera', AC: 'Avenida Calle',
};
const cardinalLabels: Record<string, string> = { S: 'Sur', N: 'Norte', E: 'Este', O: 'Oeste' };

// Accept only a complete, unambiguous Colombian street + plate. Notes belong to a separate
// field. Catastro encodes a simple "78Q Bis" as "78QBIS".
const addressPattern = /^(AVENIDA CARRERA|AVENIDA CALLE|AV CARRERA|AV CALLE|AV CRA|AV CL|CALLE|CARRERA|TRANSVERSAL|DIAGONAL|CLL|CRA|TRV|CL|KR|CR|TV|DG|AK|AC)\.?\s*(\d{1,3}(?:\s*[A-Z])?(?:\s*BIS)?)\s*(?:#|NRO\.?\s+|NO\.?\s+|N[°º]\s*|NUMERO\s+)\s*(\d{1,3}(?:\s*[A-Z])?(?:\s*BIS)?)\s*(?:(SUR|NORTE|ESTE|OESTE)\s*)?-\s*(\d{1,3})\s*(SUR|NORTE|ESTE|OESTE)?$/;

function parseQuery(address: string) {
  if (address.length > 160) return null;
  const text = address.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    .replace(/[‐‑‒–—−]/g, '-').replace(/AVENIDA-(CALLE|CARRERA)/g, 'AVENIDA $1')
    .trim().replace(/,\s*BOGOTA(?:\s+D\.?\s*C\.?)?(?:,\s*COLOMBIA)?$/, '').replace(/\s+/g, ' ');
  const match = addressPattern.exec(text);
  if (!match) return null;
  const [, kind, way, cross, before, number, after] = match;
  if (before && after) return null;
  const compact = (part: string) => part.replace(/\s/g, '').replace(/^0+(?=\d)/, '');
  const road = roadTypes[kind] + ' ' + compact(way);
  const cardinal = (before || after || '').slice(0, 1);
  const crossing = compact(cross);
  const house = String(Number(number)).padStart(2, '0');
  const plate = [crossing, house, cardinal].filter(Boolean).join(' ');

  // Catastro publishes the Kennedy corridor as AK 86, while the public SuperCADE directory
  // calls the same road Carrera 86. Query both designations in one request to catch ambiguity.
  const roads = road === 'KR 86' ? ['KR 86', 'AK 86'] : [road];
  return { road, roads, crossing, house, cardinal, plate };
}

type PlateFeature = {
  geometry?: { x?: number; y?: number };
  attributes?: { PDOTIPO?: number; PDOCODIGO?: string; PDONVIAL?: string; PDOTEXTO?: string };
};

async function plates(params: Record<string, string>, fetcher: typeof fetch): Promise<PlateFeature[]> {
  const url = new URL(service);
  url.search = new URLSearchParams({
    ...params, outFields: 'PDOCODIGO,PDONVIAL,PDOTEXTO,PDOTIPO', returnGeometry: 'true', outSR: '4326', f: 'json',
  }).toString();
  try {
    const response = await fetcher(url, {
      redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) return [];
    const data = await response.json();
    if (data?.error || data?.exceededTransferLimit || data?.spatialReference?.wkid !== 4326 ||
        !Array.isArray(data.features) || data.features.length > Number(params.resultRecordCount)) return [];
    return data.features;
  } catch {
    return [];
  }
}

function readPlate(feature: PlateFeature) {
  const attrs = feature?.attributes;
  if (attrs?.PDOTIPO !== 1 || typeof attrs.PDOCODIGO !== 'string' || !/^[A-Z0-9]{1,40}$/.test(attrs.PDOCODIGO) ||
      typeof attrs.PDONVIAL !== 'string' || typeof attrs.PDOTEXTO !== 'string') return null;
  const road = /^(CL|KR|TV|DG|AK|AC) (\d{1,3}[A-Z]?(?:BIS)?)$/.exec(attrs.PDONVIAL);
  const plate = /^(\d{1,3}[A-Z]?(?:BIS)?) (\d{2,3})(?: ([SNEO]))?$/.exec(attrs.PDOTEXTO.trim());
  if (!road || !plate) return null;
  const coordinates = { lat: feature.geometry?.y, lng: feature.geometry?.x };
  if (!validDestinationCoordinates(coordinates)) return null;
  const display = (part: string) => part.replace(/BIS$/, ' Bis');
  const direction = plate[3] ? ' ' + cardinalLabels[plate[3]] : '';
  return {
    coordinates, code: attrs.PDOCODIGO, road: attrs.PDONVIAL, plate: attrs.PDOTEXTO.trim(),
    formattedAddress: `${roadLabels[road[1]]} ${display(road[2])} # ${display(plate[1])}-${plate[2]}${direction}, Bogotá D.C.`,
  };
}

export async function findBogotaCadastreAddress(
  address: string, municipality: string, fetcher: typeof fetch = fetch,
): Promise<AddressSearchResult | null> {
  if (coverageMunicipality(municipality)?.code !== '11001') return null;
  const query = parseQuery(address);
  if (!query) return null;

  // These literals are constructed exclusively from the enums and numeric grammar above.
  const roads = query.roads.map(road => `'${road}'`).join(',');
  const variants = [query.plate, query.plate + ' '].map(plate => `'${plate}'`).join(',');
  const features = await plates({
    where: `PDOTIPO=1 AND PDONVIAL IN (${roads}) AND PDOTEXTO IN (${variants})`, resultRecordCount: '2',
  }, fetcher);
  if (features.length !== 1) return null;
  const match = readPlate(features[0]);
  if (!match || !query.roads.includes(match.road) || match.plate !== query.plate) return null;
  const territory = enrichDestination({ coordinates: match.coordinates });
  if (territory.municipalityCode !== '11001') return null;
  if (match.road !== query.road && territory.locality !== 'Kennedy') return null;

  return {
    status: 'SELECT_ADDRESS',
    candidates: [{
      placeId: 'catastro-bogota:' + match.code, coordinates: match.coordinates,
      formattedAddress: match.formattedAddress, source: 'BOGOTA_CADASTRE',
      countryCode: 'CO', municipality: territory.municipality, locality: territory.locality,
    }],
    message: 'Catastro Bogotá encontró la placa. Selecciona la dirección y revisa el punto de entrega.',
  };
}

// Nearby primary entrance labels are suggestions only. Never replace the customer's pin.
export async function reverseBogotaCadastreAddress(point: { lat: number; lng: number }, fetcher: typeof fetch = fetch) {
  if (!validDestinationCoordinates(point)) return null;
  const area = enrichDestination({ coordinates: point });
  if (area.municipalityCode !== '11001' || !area.municipality || !area.locality || area.geographicExclusion) return null;
  const radius = 25;
  const features = await plates({
    where: 'PDOTIPO=1', geometry: `${point.lng},${point.lat}`, geometryType: 'esriGeometryPoint', inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects', distance: String(radius), units: 'esriSRUnit_Meter', resultRecordCount: '64',
  }, fetcher);

  // The ArcGIS query does not guarantee distance ordering. If the closest door has
  // an unsupported label, do not silently substitute a more distant one.
  const ranked = [];
  for (const feature of features) {
    const coordinates = { lat: feature?.geometry?.y, lng: feature?.geometry?.x };
    if (!validDestinationCoordinates(coordinates)) return null;
    const distance = haversine(point, coordinates);
    if (distance <= radius) ranked.push({ feature, distance });
  }
  ranked.sort((a, b) => a.distance - b.distance);
  if (!ranked.length || (ranked[1] && ranked[1].distance - ranked[0].distance < 2)) return null;
  const nearest = readPlate(ranked[0].feature);
  if (!nearest) return null;
  const door = enrichDestination({ coordinates: nearest.coordinates });
  if (door.municipalityCode !== '11001' || door.locality !== area.locality || door.geographicExclusion) return null;
  return {
    address: nearest.formattedAddress, formattedAddress: nearest.formattedAddress, municipality: area.municipality,
    locality: area.locality, countryCode: 'CO', source: 'BOGOTA_CADASTRE', approximate: true, status: 'OK',
  } as const;
}
