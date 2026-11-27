import type {GpsPoint} from './station'

export function readMapLines(text:string): GpsPoint[][] {
  const document=JSON.parse(text)
  if (document?.type!=='FeatureCollection' || !Array.isArray(document.features)) {
    throw new Error('Ожидается GeoJSON FeatureCollection с координатами WGS84.')
  }
  const lines: GpsPoint[][]=[]
  let vertices=0
  function addLine(list:unknown) {
    if (!Array.isArray(list) || list.length<2) return
    vertices+=list.length
    if (vertices>12000) throw new Error('Карта должна содержать до 12 000 вершин.')
    lines.push(list.map(coordinate=>{
      if (!Array.isArray(coordinate)) throw new Error('Некорректная вершина GeoJSON.')
      const [lon,lat]=coordinate
      if (!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180) {
        throw new Error('Координаты карты должны быть в WGS84.')
      }
      return {lat,lon}
    }))
  }
  for (const feature of document.features) {
    const geometry=feature?.geometry
    if (!geometry || !Array.isArray(geometry.coordinates)) continue
    switch (geometry.type) {
      case 'LineString': addLine(geometry.coordinates);break
      case 'MultiLineString':
      case 'Polygon': geometry.coordinates.forEach(addLine);break
      case 'MultiPolygon': geometry.coordinates.forEach((polygon:unknown)=>{
        if (Array.isArray(polygon)) polygon.forEach(addLine)
      });break
    }
  }
  if (!lines.length) throw new Error('В GeoJSON нет линий или контуров полигонов.')
  return lines
}
