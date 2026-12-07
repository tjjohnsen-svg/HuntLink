// Current wind on the map: a small arrow plus speed. This is the only file that talks to a weather service,
// so a different provider can be swapped in by changing windAt() alone.
// Provider: US National Weather Service (api.weather.gov). Public domain, free, no key, US only.
// Privacy: only your own spot, rounded to about 1 km, is sent, and only while your GPS is on and there is signal.
const API = 'https://api.weather.gov';
const POINTS = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
const REFRESH = 20*60000, MOVE = 3000;

async function json(url) {
  const r = await fetch(url, {headers:{Accept:'application/geo+json'}});
  if (!r.ok) throw new Error('weather '+r.status);
  return r.json();
}

// Returns {from: degrees the wind blows from, label: 'WSW', speed: '5 mph'} or throws (outside the US, no signal, service down).
export async function windAt(lat, lng) {
  const point = await json(`${API}/points/${lat.toFixed(2)},${lng.toFixed(2)}`);
  const hourly = await json(point.properties.forecastHourly);
  const now = Date.now();
  const period = hourly.properties.periods.find(p => Date.parse(p.startTime) <= now && now < Date.parse(p.endTime)) || hourly.properties.periods[0];
  const label = String(period.windDirection || '').toUpperCase(), from = POINTS.indexOf(label)*22.5;
  const speed = String(period.windSpeed || '').replace(/\s+/g,' ').trim();
  if (!/^\d/.test(speed)) throw new Error('weather: no wind');
  return {from: from >= 0 ? from : null, label, speed};
}

// Adds the hidden wind badge to a Leaflet map. Call update(lat,lng) on each GPS fix; it fetches at most every 20 minutes
// or after moving about 2 miles, and hides itself if the lookup fails.
export function addWind(map) {
  if (!document.getElementById('windStyle')) document.head.insertAdjacentHTML('beforeend','<style id="windStyle">.wind-badge{display:flex;align-items:center;gap:4px;background:#fff;color:#1d2a1d;border-radius:8px;padding:4px 8px;font:600 14px system-ui,sans-serif;box-shadow:0 1px 4px #0006}.wind-badge[hidden]{display:none}.wind-badge svg{width:18px;height:18px;fill:#1d2a1d}</style>');
  const box = L.DomUtil.create('div', 'wind-badge');
  box.hidden = true; box.setAttribute('role','status');
  const control = L.control({position:'topright'});
  control.onAdd = () => box;
  control.addTo(map);
  let last = null, busy = false;
  const hide = () => { box.hidden = true; window.huntlinqWindText = null; };
  async function update(lat, lng) {
    if (busy || !navigator.onLine) return;
    if (last && Date.now()-last.time < REFRESH && map.distance([lat,lng], last.at) < MOVE) return;
    busy = true;
    try {
      const w = await windAt(lat, lng);
      last = {time: Date.now(), at: [lat,lng]};
      const arrow = w.from === null ? '' : `<svg viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(${w.from+180}deg)"><path d="M12 2l6 18-6-4-6 4z"/></svg>`;
      box.innerHTML = `${arrow}<span>${w.speed.replace(/</g,'')}</span>`;
      window.huntlinqWindText = `Wind ${w.speed}${w.label ? ' from the '+w.label : ''}, from the National Weather Service hourly forecast for your area.`;
      box.title = box.ariaLabel = window.huntlinqWindText;
      box.hidden = false;
    } catch { last = {time: Date.now()-REFRESH+120000, at: [lat,lng]}; hide(); }
    finally { busy = false; }
  }
  return {update, hide};
}
