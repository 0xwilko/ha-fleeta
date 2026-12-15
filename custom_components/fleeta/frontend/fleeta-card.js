/* FLEETA Car card - comes with the FLEETA (BlackVue) integration for Home Assistant.
 * Unofficial community card. Not made or endorsed by BlackVue or Pittasoft.
 * By Tim Wilkinson (0xwilko). MIT licence. https://github.com/0xwilko/ha-fleeta */
(() => {
  const TAG = 'fleeta-card';
  if (customElements.get(TAG)) return;
  const VERSION = '1.7.1';

  const DEFAULTS = {
    place: 'zone', hours_to_show: 24, map_style: 'light', trail_buttons: true, show_map: true,
    show_links: true, places_path: '',
  };
  const BAD = ['unavailable', 'unknown', ''];

  // Where the Footage and FLEETA app buttons go.
  const FLEETA_WEB = 'https://app.fleeta.io/';
  const APP_IOS = 'https://apps.apple.com/app/id6739498082';
  const APP_ANDROID = 'https://play.google.com/store/apps/details?id=comb.blackvuec.fleeta';
  const appLink = () => {
    const ua = navigator.userAgent || '';
    if (/android/i.test(ua)) return APP_ANDROID;
    if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return APP_IOS;
    return FLEETA_WEB;
  };
  // Opens a web address in a new tab, or in the phone's browser from the Home Assistant app.
  // A real link is clicked rather than calling window.open: the Home Assistant iPhone/iPad app
  // ignores window.open from a card, but it always opens a link that is marked to open in a new tab.
  const openUrl = (url) => {
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  // A stop's position in Google Maps (opens the Google Maps app on a phone). Only used when a stop is tapped.
  const mapLink = (lat, lon) => 'https://www.google.com/maps/search/?api=1&query=' + Number(lat).toFixed(5) + ',' + Number(lon).toFixed(5);

  // Working out the places stopped at, from Home Assistant's history of the car's position, speed and status.
  // FLEETA sends these every few minutes, so a stop is a run of readings in one place with the car seen still.
  const STOP_MOVE_M = 120;               // readings this close together count as one place (GPS drifts a little)
  const STOP_SLOW_KMH = 2;               // slower than this counts as still
  const STOP_MIN_MS = 8 * 60000;         // a stop lasts at least this long (more than one reading)...
  const STOP_SMALL_ZONE_M = 200;         // ...unless it is in a small named zone, such as a shop or a school
  const STOP_OFFLINE_MS = 45 * 60000;    // camera offline this long in one place counts as parked
  const STOP_LEAD_MS = 18 * 3600000;     // history read from before the day, to find when an overnight stop began
  const TO_KMH = { mph: 1.609344, 'km/h': 1, 'm/s': 3.6, kn: 1.852 };

  // Labels used when Home Assistant has no translation to hand.
  const STATUS_TEXT = { driving: 'Driving', parked: 'Parked', offline: 'Offline' };
  const EVENT_TEXT = {
    parking_impact: 'Parking impact', driving_impact: 'Driving impact', harsh_braking: 'Harsh braking',
    harsh_acceleration: 'Harsh acceleration', sharp_turn: 'Sharp turn', overspeed: 'Overspeed',
    speed_limit: 'Over the speed limit', manual: 'Manual recording', drowsy: 'Drowsy driving',
    distracted: 'Distracted driving', undetected: 'Driver not detected', calling: 'Phone call', smoking: 'Smoking',
    seatbelt: 'Seatbelt not fastened', geofence_enter: 'Geofence entered', geofence_exit: 'Geofence left',
    geofence_pass: 'Geofence passed', geofence_speed: 'Geofence speeding', other: 'Other',
  };
  const EVENT_ICON = {
    parking_impact: 'mdi:car-emergency', driving_impact: 'mdi:car-emergency', harsh_braking: 'mdi:car-brake-alert',
    harsh_acceleration: 'mdi:speedometer', sharp_turn: 'mdi:arrow-u-left-top', overspeed: 'mdi:speedometer-medium',
    speed_limit: 'mdi:sign-direction-remove', manual: 'mdi:record-rec', geofence_enter: 'mdi:map-marker-check',
    geofence_exit: 'mdi:map-marker-remove', geofence_pass: 'mdi:map-marker-path', geofence_speed: 'mdi:map-marker-alert',
  };
  const SPEED_EVENTS = ['overspeed', 'speed_limit', 'geofence_speed'];
  const CHANNEL_TEXT = { front: 'Front', rear: 'Rear', interior: 'Inside', option: 'Extra' };
  const CHANNEL_ORDER = ['front', 'rear', 'interior', 'option'];
  // The camera channels an event recorded on, in a fixed order (front first).
  const evChannels = (list) => CHANNEL_ORDER.filter((c) => Array.isArray(list) && list.includes(c));
  // File name for a saved clip, e.g. dashcam-2026-12-15_1928-rear.
  const clipName = (t, ch) => {
    const d = new Date(isFinite(t) ? t : Date.now());
    const p2 = (v) => String(v).padStart(2, '0');
    return 'dashcam-' + d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + '_' + p2(d.getHours()) + p2(d.getMinutes()) + '-' + ch;
  };
  // Only Home Assistant's own playback address for a clip is ever played or saved.
  const clipUrl = (u) => (typeof u === 'string' && u.startsWith('/api/fleeta/event_video/') ? u : null);

  // One shared cache of place names, so several cards and page reloads don't repeat lookups.
  const GEO_KEY = 'fleeta-card-places';
  const geoMem = new Map();
  let geoLast = 0;
  let geoBusy = false;
  const geoRead = () => { try { return JSON.parse(localStorage.getItem(GEO_KEY) || '{}') || {}; } catch (e) { return {}; } };
  const geoSave = (k, v) => {
    try {
      const all = geoRead();
      all[k] = v;
      const keys = Object.keys(all);
      if (keys.length > 200) keys.slice(0, keys.length - 200).forEach((x) => { delete all[x]; });
      localStorage.setItem(GEO_KEY, JSON.stringify(all));
    } catch (e) { /* storage unavailable */ }
  };
  const clean = (s) => String(s == null ? '' : s).replace(/[<>]/g, '').trim().slice(0, 60);

  // Hours of the chosen day the route shows. The route never goes back past midnight of that day.
  const HOUR_CHOICES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 22, 24];
  const hourText = (h) => (h ? h + (h === 1 ? ' hour' : ' hours') : 'Off');
  // The nearest choice to an hours value (older cards allowed up to 168).
  const toHours = (v) => {
    const n = Math.max(0, Math.min(24, Number(v)));
    if (!isFinite(n)) return 24;
    return HOUR_CHOICES.reduce((best, h) => (Math.abs(h - n) < Math.abs(best - n) ? h : best), 24);
  };
  const TRAIL_KEY = 'fleeta-card-trail';
  // The hours picked on the card are kept in this browser until the default hours are changed.
  const trailKey = (c) => String(c.entity || 'first-car');
  const trailRead = (c, base) => {
    try {
      const v = (JSON.parse(localStorage.getItem(TRAIL_KEY) || '{}') || {})[trailKey(c)];
      if (v && v.base === base && HOUR_CHOICES.includes(v.value)) return v.value;
    } catch (e) { /* storage unavailable */ }
    return null;
  };
  const trailSave = (c, base, value) => {
    try {
      const all = JSON.parse(localStorage.getItem(TRAIL_KEY) || '{}') || {};
      all[trailKey(c)] = { base, value };
      localStorage.setItem(TRAIL_KEY, JSON.stringify(all));
    } catch (e) { /* storage unavailable */ }
  };

  // Map colours: the OpenStreetMap map, coloured on the device. The map pictures come through Home Assistant's
  // own map service where it has one (2026.11 and newer), otherwise straight from OpenStreetMap.
  const OSM_CREDIT = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
  const ROAD_CREDIT = 'Roads guessed by <a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noopener">FOSSGIS</a> · '
    + '<a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">fix the map</a>';
  const LOOKS = {
    light: { name: 'Light', filter: 'grayscale(0.5) brightness(1.05) contrast(0.92)', dark: false },
    colorful: { name: 'Colourful', filter: '', dark: false },
    gray: { name: 'Grey', filter: 'grayscale(1) brightness(1.04) contrast(0.9)', dark: false },
    dark: { name: 'Dark', filter: 'invert(0.9) hue-rotate(170deg) brightness(1.5) contrast(1.2) saturate(0.6)', dark: true },
  };
  const LOOK_CHOICES = [['light', 'Light'], ['colorful', 'Colourful'], ['gray', 'Grey'], ['dark', 'Dark'], ['auto', 'Follow my theme']];
  // Map styles from Home Assistant's own map (card 1.3.5 to 1.5.x) and the nearest look here.
  const OLD_LOOKS = { default: 'light', muted: 'light', toner: 'gray', natural: 'colorful', neon: 'dark' };
  const TILE_DIRECT = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  // Home Assistant's map service hands out a short-lived token for its map pictures, renewed every 20 minutes.
  const tileState = { url: null, token: null, asked: null, listeners: new Set(), lastRenew: 0 };
  const renewTileToken = async (hass) => {
    const r = await hass.callWS({ type: 'map_tiles/access_token' });
    if (!r || typeof r.token !== 'string' || !r.token) throw new Error('no map token');
    if (r.token !== tileState.token) {
      tileState.token = r.token;
      tileState.listeners.forEach((fn) => fn(r.token));
    }
  };
  const tileSource = (hass) => {
    if (!tileState.asked) {
      tileState.asked = (async () => {
        const origin = String((hass.auth && hass.auth.data && hass.auth.data.hassUrl) || location.origin).replace(/\/+$/, '');
        try {
          await renewTileToken(hass);
          tileState.url = origin + '/api/map_tiles/raster/{z}/{x}/{y}.png?token={token}';
          tileState.hass = hass;
          setInterval(() => renewTileToken(tileState.hass).catch(() => { /* the next one tries again */ }), 20 * 60000);
        } catch (e) {
          tileState.url = TILE_DIRECT;
        }
        return tileState;
      })();
    }
    return tileState.asked;
  };

  // Colours. The route goes from a pale shade of the route colour (earliest) to the full colour (latest).
  const ROUTE_COLOUR = '#e53935';
  const TRACE_COLOURS = { moving: '#2ecc71', stopped: '#e53935', guess: '#f4c20d' };
  const PREFS_KEY = 'fleeta-card';
  const hexOk = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
  const rgbOf = (c) => {
    if (typeof c !== 'string') return [229, 57, 53];
    let m = /^#([0-9a-f]{3})$/i.exec(c);
    if (m) return m[1].split('').map((x) => parseInt(x + x, 16));
    m = /^#([0-9a-f]{6})$/i.exec(c);
    if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
    // A Home Assistant theme colour ("deep-orange") or a CSS colour name ("red"): let the browser work it out.
    try {
      const theme = getComputedStyle(document.documentElement).getPropertyValue('--' + c + '-color').trim();
      const d = document.createElement('div');
      d.style.color = theme || c;
      if (!d.style.color) return [229, 57, 53];
      document.body.appendChild(d);
      const got = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(d).color);
      d.remove();
      if (got) return [Number(got[1]), Number(got[2]), Number(got[3])];
    } catch (e) { /* fall through */ }
    return [229, 57, 53];
  };
  const toHex = (c) => '#' + rgbOf(c).map((n) => n.toString(16).padStart(2, '0')).join('');
  const mixRgb = (a, b, f) => a.map((x, i) => Math.round(x + (b[i] - x) * f));
  const rgbText = (c) => 'rgb(' + c.join(',') + ')';
  // Route colour: the colour picker's [red, green, blue], a #hex colour, or a theme colour name such as "red".
  const toColour = (v) => {
    if (Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(Number(n)) && n >= 0 && n <= 255)) {
      return '#' + v.map((n) => Math.round(Number(n)).toString(16).padStart(2, '0')).join('');
    }
    if (typeof v === 'string' && (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(v) || /^[a-z][a-z-]{1,30}$/.test(v))) return v;
    return null;
  };
  // A dashboard page for the Places stopped button, e.g. "/dashboard-home/stops".
  const toPath = (v) => {
    const p = String(v == null ? '' : v).trim();
    return /^\/[A-Za-z0-9_\-./?=&%#]{0,200}$/.test(p) && !p.startsWith('//') ? p : '';
  };

  // Street/area and town from OpenStreetMap. Only used when the card is set to "Street and town".
  async function lookupPlace(lat, lon) {
    const key = lat.toFixed(3) + ',' + lon.toFixed(3);
    if (geoMem.has(key)) return geoMem.get(key);
    const saved = geoRead()[key];
    if (saved) { geoMem.set(key, saved); return saved; }
    // OpenStreetMap asks for no more than one lookup a second; one a minute is plenty here.
    if (geoBusy || Date.now() - geoLast < 60000) return null;
    geoBusy = true;
    geoLast = Date.now();
    try {
      const url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&addressdetails=1&accept-language=en'
        + '&lat=' + encodeURIComponent(lat.toFixed(5)) + '&lon=' + encodeURIComponent(lon.toFixed(5));
      const r = await fetch(url, { headers: { Accept: 'application/json' }, referrerPolicy: 'strict-origin-when-cross-origin' });
      if (!r.ok) return null;
      const j = await r.json();
      const a = (j && j.address) || {};
      const area = clean(a.suburb || a.neighbourhood || a.quarter || a.village || a.hamlet || a.road);
      const town = clean(a.city || a.town || a.municipality || a.county);
      const text = [area, town].filter((x, i, arr) => x && arr.indexOf(x) === i).join(', ');
      if (!text) return null;
      geoMem.set(key, text);
      geoSave(key, text);
      return text;
    } catch (e) {
      return null;
    } finally {
      geoBusy = false;
    }
  }

  const ago = (iso) => {
    const t = Date.parse(iso);
    if (!isFinite(t)) return '';
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 45) return 'Just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    if (s < 7 * 86400) return Math.floor(s / 86400) + ' d ago';
    return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  };

  // Non-breaking spaces, so "1 h 25 min" or "10 h ago" never splits across two lines.
  const nbsp = (t) => String(t || '').replace(/ /g, '\u00a0');

  const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const compass = (deg) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
  const words = (s) => { const t = String(s || '').replace(/_/g, ' ').trim(); return t ? t.charAt(0).toUpperCase() + t.slice(1) : ''; };
  const mins = (m) => {
    const n = Number(m);
    if (!isFinite(n) || n <= 0) return '';
    if (n < 60) return Math.round(n) + ' min';
    const h = Math.floor(n / 60), r = Math.round(n % 60);
    return h + ' h' + (r ? ' ' + r + ' min' : '');
  };
  // How long something lasted, from milliseconds.
  const span = (ms) => {
    const m = Math.max(0, Math.round(ms / 60000));
    if (m < 1) return 'Under 1 min';
    if (m < 60) return m + ' min';
    const h = Math.floor(m / 60), r = m % 60;
    if (h < 48) return h + ' h' + (r ? ' ' + r + ' min' : '');
    const d = Math.floor(h / 24), hh = h % 24;
    return d + ' d' + (hh ? ' ' + hh + ' h' : '');
  };

  /* ---------- dates, numbers and units in the user's own format ---------- */
  const lang = (h) => (h && h.locale && h.locale.language) || (h && h.language) || navigator.language || 'en-GB';
  const hour12 = (h) => {
    const tf = h && h.locale && h.locale.time_format;
    return tf === '12' ? true : tf === '24' ? false : undefined;
  };
  const clock = (h, d) => {
    try { return new Intl.DateTimeFormat(lang(h), { hour: '2-digit', minute: '2-digit', hour12: hour12(h) }).format(d); } catch (e) { return d.toTimeString().slice(0, 5); }
  };
  const dayStart = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
  // A local date as YYYY-MM-DD (the date picker's format), and that day midnight to midnight.
  const isoDay = (t) => {
    const d = new Date(t);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  const dayOf = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const n = new Date(d);
    n.setDate(n.getDate() + 1);
    return { from: d.getTime(), to: n.getTime() };
  };
  // Today's route is asked for again this often while the card is open (FLEETA is only asked when the car moved).
  const ROUTE_REFRESH_MS = 3 * 60000;
  // While gaps are being matched to roads in the background, the route is asked for again this soon.
  const PENDING_RETRY_MS = 12000;
  const dayName = (h, d) => {
    const diff = Math.round((dayStart(Date.now()) - dayStart(d)) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    try {
      if (diff > 1 && diff < 7) return new Intl.DateTimeFormat(lang(h), { weekday: 'short' }).format(d);
      return new Intl.DateTimeFormat(lang(h), { day: 'numeric', month: 'short' }).format(d);
    } catch (e) { return d.toDateString().slice(0, 10); }
  };
  const when = (h, t) => { const d = new Date(t); return isFinite(d) ? dayName(h, d) + ' ' + clock(h, d) : '-'; };
  const num = (h, n, dp) => {
    try { return Number(n).toLocaleString(lang(h), { minimumFractionDigits: dp, maximumFractionDigits: dp }); } catch (e) { return Number(n).toFixed(dp); }
  };
  const KMH_TO = { mph: 0.621371, 'km/h': 1, 'm/s': 1 / 3.6, kn: 0.539957 };
  const fromKmh = (kmh, unit) => (KMH_TO[unit] ? Number(kmh) * KMH_TO[unit] : null);

  /* ---------- place names ---------- */
  const R_EARTH = 6371000;
  const metres = (aLat, aLon, bLat, bLon) => {
    const r = Math.PI / 180;
    const dLat = (bLat - aLat) * r, dLon = (bLon - aLon) * r;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(x)));
  };

  /* ---------- small DOM helpers (all text is written as text, never as HTML) ---------- */
  const mk = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const mkIcon = (name, cls) => { const i = document.createElement('ha-icon'); i.setAttribute('icon', name); if (cls) i.className = cls; return i; };
  const add = (parent, ...kids) => { kids.forEach((k) => { if (k) parent.appendChild(k); }); return parent; };

  const CSS = `
  :host{display:block}
  *{box-sizing:border-box}
  ha-card{position:relative;overflow:hidden;padding:18px;border-radius:26px;color:#fff;
    background:radial-gradient(120% 80% at 0% 0%,rgba(70,110,255,.20),rgba(70,110,255,0) 60%),linear-gradient(165deg,#172650 0%,#0e1834 55%,#0a1228 100%);
    border:1.5px solid rgba(125,155,255,.38);
    box-shadow:0 12px 34px rgba(4,10,30,.55),inset 0 1px 0 rgba(255,255,255,.07),inset 0 0 40px rgba(80,120,255,.08);
    font-family:var(--ha-font-family-body,Roboto,"Helvetica Neue",Arial,sans-serif)}
  .head{display:flex;align-items:center;gap:14px;min-width:0;cursor:pointer;outline:none}
  .badge{flex:none;width:58px;height:58px;border-radius:16px;display:flex;align-items:center;justify-content:center;
    background:linear-gradient(160deg,#4b7cff,#1f46c8);border:1px solid rgba(160,190,255,.55);
    box-shadow:0 0 18px rgba(70,120,255,.45),inset 0 1px 0 rgba(255,255,255,.35)}
  .badge ha-icon{--mdc-icon-size:32px;color:#fff}
  .sep{flex:none;width:1.5px;align-self:stretch;margin:6px 2px;background:rgba(140,165,255,.30)}
  .who{flex:1;min-width:0}
  .name,.place,.lh span,.lbl{overflow-wrap:break-word;word-break:normal;hyphens:manual;
    display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  .name{font-size:24px;font-weight:700;line-height:1.15}
  .place{margin-top:3px;font-size:16px;font-weight:500;line-height:1.25;color:#86a6ff}
  .pill{flex:none;display:flex;align-items:center;gap:6px;height:36px;padding:0 14px 0 11px;border-radius:18px;font-size:15px;font-weight:600;white-space:nowrap;
    border:1.5px solid #35c47c;color:#eafff3;background:rgba(53,196,124,.10)}
  .pill ha-icon{--mdc-icon-size:20px;color:#35c47c}
  .pill.off{border-color:#7d879c;color:#cfd6e4;background:rgba(125,135,156,.12)}
  .pill.off ha-icon{color:#9aa4b8}
  .map{margin-top:16px;border-radius:18px;overflow:hidden;background:#dfe6ee;min-height:60px;
    --ha-card-border-radius:18px;--ha-card-border-width:0;--ha-card-box-shadow:none;--ha-card-background:transparent;
    box-shadow:0 0 0 1px rgba(140,165,255,.25)}
  .map.hide{display:none}
  .trail{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}
  .trail[hidden],.trail.hide{display:none}
  .ctl .pick{display:flex;align-items:center;gap:6px;height:38px;padding:0 10px;border-radius:14px;color:#e6ecfb;cursor:pointer;
    background:linear-gradient(160deg,rgba(28,46,96,.85),rgba(16,28,62,.85));border:1px solid rgba(125,155,255,.24)}
  .ctl .pick ha-icon{flex:none;--mdc-icon-size:18px;color:#8fb0ff}
  .ctl .pick:focus-within{box-shadow:0 0 0 2px #6f95ff}
  .ctl input,.ctl select{font:inherit;font-size:14px;font-weight:600;color:#e6ecfb;background:transparent;border:0;outline:none;
    color-scheme:dark;min-width:0;padding:0;cursor:pointer}
  .ctl select option{color:#111;background:#fff}
  .ctl .tb{font:inherit;display:flex;align-items:center;gap:6px;height:38px;padding:0 13px;border-radius:14px;font-size:14px;font-weight:700;
    cursor:pointer;color:#e6ecfb;background:linear-gradient(160deg,rgba(40,64,128,.9),rgba(20,36,80,.9));border:1px solid rgba(140,170,255,.32)}
  .ctl .tb ha-icon{--mdc-icon-size:18px;color:#8fb0ff}
  .ctl .tb.on{color:#fff;background:linear-gradient(160deg,#35c47c,#1f9a5c);border-color:rgba(170,255,210,.6);box-shadow:0 0 10px rgba(53,196,124,.35)}
  .ctl .tb.on ha-icon{color:#fff}
  .ctl .tb:focus-visible{outline:none;box-shadow:0 0 0 2px #6f95ff}
  .ctl .sb{width:38px;padding:0;justify-content:center;margin-left:auto}
  .map .none{display:flex;align-items:center;justify-content:center;height:180px;color:#5b6780;font-size:14px}
  .links{display:grid;gap:10px;margin-top:14px}
  .links.hide{display:none}
  .lrow{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;padding:8px;border-radius:18px;
    background:linear-gradient(160deg,rgba(28,46,96,.85),rgba(16,28,62,.85));border:1px solid rgba(125,155,255,.24);
    box-shadow:inset 0 1px 0 rgba(255,255,255,.05)}
  .lrow.one{grid-template-columns:1fr 2fr}
  .lh{display:flex;align-items:center;gap:8px;min-width:0;padding-left:6px}
  .lh ha-icon{flex:none;--mdc-icon-size:26px;color:#5a86ff}
  .lh span{min-width:0;font-size:15.5px;font-weight:700;line-height:1.15}
  .go{font:inherit;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:58px;padding:6px 4px;
    box-sizing:border-box;text-decoration:none;-webkit-tap-highlight-color:transparent;
    border-radius:14px;font-size:13px;font-weight:600;line-height:1.1;color:#e6ecfb;text-align:center;cursor:pointer;
    background:linear-gradient(160deg,rgba(40,64,128,.9),rgba(20,36,80,.9));border:1px solid rgba(140,170,255,.32)}
  .go ha-icon{--mdc-icon-size:22px;color:#8fb0ff}
  .go:hover{border-color:rgba(160,190,255,.55)}
  .go:focus-visible{outline:none;box-shadow:0 0 0 2px #6f95ff}
  .go[hidden]{display:none}
  .tiles{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:14px}
  .tile{display:flex;align-items:center;gap:12px;min-width:0;padding:14px 16px;border-radius:18px;cursor:pointer;outline:none;
    background:linear-gradient(160deg,rgba(28,46,96,.85),rgba(16,28,62,.85));border:1px solid rgba(125,155,255,.24);
    box-shadow:inset 0 1px 0 rgba(255,255,255,.05);transition:border-color .15s ease,transform .1s ease}
  .tile:hover{border-color:rgba(160,190,255,.5)}
  .tile:active{transform:scale(.985)}
  .tile:focus-visible,.head:focus-visible{box-shadow:0 0 0 2px #6f95ff}
  .tile ha-icon{flex:none;--mdc-icon-size:30px;color:#5a86ff}
  .txt{flex:1;min-width:0;text-align:right}
  .val{font-size:21px;font-weight:700;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .val.long{font-size:16.5px;line-height:1.15;white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
  .lbl{margin-top:2px;font-size:13.5px;line-height:1.25;color:#9db0da}
  .tile.wide{grid-column:1 / -1;padding:10px 16px 10px 10px;gap:14px}
  .pic{position:relative;flex:none;width:46%;max-width:220px;aspect-ratio:16/9;border-radius:12px;overflow:hidden;background:#0a1228;
    border:1px solid rgba(125,155,255,.30);box-shadow:0 4px 14px rgba(0,0,0,.35)}
  .pic img{display:block;width:100%;height:100%;object-fit:cover}
  .pic .expand{position:absolute;right:6px;bottom:6px;width:26px;height:26px;border-radius:8px;display:flex;align-items:center;justify-content:center;
    background:rgba(0,0,0,.55);border:1px solid rgba(255,255,255,.25)}
  .pic .expand ha-icon{--mdc-icon-size:18px;color:#fff}
  .tile.wide .ic{flex:none;--mdc-icon-size:30px;color:#5a86ff;margin-left:6px}
  .tile.has-pic .ic{display:none}
  .tile:not(.has-pic) .pic{display:none}
  .dir{transition:transform .6s ease}
  .msg{padding:22px 6px;text-align:center;color:#c9d4ee;font-size:15px;line-height:1.5}
  .ver{margin-top:10px;text-align:right;font-size:11px;letter-spacing:.3px;color:rgba(157,176,218,.55);user-select:none}
  /* Narrower cards. Set from the card's own width (not the screen's), so a card in a narrow dashboard column
     on a tablet or desktop gets the compact layout too. */
  .sz-m .head{gap:12px}
  .sz-m .badge{width:52px;height:52px;border-radius:15px}
  .sz-m .badge ha-icon{--mdc-icon-size:28px}
  .sz-m .name{font-size:21px}
  .sz-m .place{font-size:15px}
  .sz-m .pill{height:32px;padding:0 11px 0 9px;font-size:14px;gap:5px}
  .sz-m .pill ha-icon{--mdc-icon-size:18px}
  .sz-m .lrow{grid-template-columns:1fr 1fr}
  .sz-m .lrow.one{grid-template-columns:1fr}
  .sz-m .lh{grid-column:1 / -1;padding:2px 4px 0}
  .sz-m .tiles{gap:10px}
  .sz-m .tile{padding:12px 14px;gap:10px}
  .sz-m .tile ha-icon{--mdc-icon-size:26px}
  .sz-m .val{font-size:18px}
  .sz-m .val.long{font-size:15.5px}
  .sz-m .lbl{font-size:13px}
  .sz-s{padding:14px}
  .sz-s .head{gap:10px}
  .sz-s .badge{width:46px;height:46px;border-radius:13px}
  .sz-s .badge ha-icon{--mdc-icon-size:26px}
  .sz-s .sep{margin:6px 0}
  .sz-s .name{font-size:19px}
  .sz-s .place{font-size:14px}
  .sz-s .pill{width:36px;height:36px;padding:0;justify-content:center}
  .sz-s .pill span{display:none}
  .sz-s .pill ha-icon{--mdc-icon-size:20px}
  .sz-s .map{margin-top:12px}
  .sz-s .trail{gap:6px}
  .sz-s .ctl .pick{padding:0 8px;gap:4px}
  .sz-s .ctl input,.sz-s .ctl select{font-size:13px}
  .sz-s .ctl .tb{padding:0 10px;font-size:13px}
  .sz-s .ctl .sb{padding:0}
  .sz-s .links{gap:8px;margin-top:12px}
  .sz-s .lrow{gap:6px;padding:6px}
  .sz-s .lh span{font-size:15px}
  .sz-s .go{min-height:52px;font-size:12.5px}
  .sz-s .tiles{gap:8px;margin-top:12px}
  .sz-s .tile:not(.wide){flex-direction:column;align-items:flex-start;gap:6px;padding:12px}
  .sz-s .tile:not(.wide) .txt{width:100%;text-align:left}
  .sz-s .lbl{font-size:12.5px}
  .sz-s .tile.wide{padding:8px 12px 8px 8px;gap:10px}
  .sz-s .pic{width:44%}
  `;

  // The detail screens open over the whole dashboard, so they live in their own layer on the page.
  const SHEET_CSS = `
  :host{all:initial}
  *{box-sizing:border-box}
  .wrap{position:fixed;inset:0;z-index:999;font-family:var(--ha-font-family-body,Roboto,"Helvetica Neue",Arial,sans-serif);color:#fff;
    -webkit-tap-highlight-color:transparent}
  .scrim{position:absolute;inset:0;background:rgba(2,6,18,.62);opacity:0;transition:opacity .25s ease;touch-action:none}
  .open .scrim{opacity:1}
  .sheet{position:absolute;left:0;right:0;bottom:0;height:92vh;height:92dvh;display:flex;flex-direction:column;
    border-radius:26px 26px 0 0;overflow:hidden;
    background:radial-gradient(120% 50% at 0% 0%,rgba(70,110,255,.22),rgba(70,110,255,0) 60%),linear-gradient(170deg,#18285a 0%,#0e1834 45%,#0a1228 100%);
    border-top:1.5px solid rgba(125,155,255,.45);box-shadow:0 -14px 40px rgba(0,0,0,.6);
    transform:translateY(100%);transition:transform .28s cubic-bezier(.2,.8,.2,1)}
  .open .sheet{transform:translateY(0)}
  .sheet.dragging{transition:none}
  .sheet.dark{height:100vh;height:100dvh;border-radius:0;border-top:0;background:#03050b}
  .top{flex:none;padding:10px 18px 12px;touch-action:none;cursor:grab;user-select:none}
  .dark .top{padding-top:max(14px,env(safe-area-inset-top))}
  .grab{width:42px;height:5px;border-radius:3px;background:rgba(170,190,240,.45);margin:0 auto 12px}
  .dark .grab{display:none}
  .sh{display:flex;align-items:center;gap:12px}
  .bdg{flex:none;width:44px;height:44px;border-radius:13px;display:flex;align-items:center;justify-content:center;
    background:linear-gradient(160deg,#4b7cff,#1f46c8);border:1px solid rgba(160,190,255,.55);box-shadow:0 0 14px rgba(70,120,255,.45)}
  .bdg ha-icon{--mdc-icon-size:26px;color:#fff}
  .st{flex:1;min-width:0}
  .st .t{font-size:13px;color:#9db0da;letter-spacing:.3px;text-transform:uppercase}
  .st .v{font-size:20px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .x{flex:none;width:40px;height:40px;border-radius:20px;display:flex;align-items:center;justify-content:center;cursor:pointer;
    background:rgba(255,255,255,.08);border:1px solid rgba(160,190,255,.25);color:#cfd6e4;padding:0}
  .x ha-icon{--mdc-icon-size:22px}
  .x:focus-visible,.act:focus-visible,.seg button:focus-visible{outline:none;box-shadow:0 0 0 2px #6f95ff}
  .body{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;
    padding:0 18px calc(24px + env(safe-area-inset-bottom))}
  .dark .body{padding:0 0 calc(24px + env(safe-area-inset-bottom))}
  .dark .pad{padding:0 16px}
  .hero{margin:6px 2px 4px;display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
  .hero .big{font-size:46px;font-weight:800;letter-spacing:-.5px;line-height:1}
  .hero .u{font-size:20px;color:#9db0da;font-weight:600}
  .sub{font-size:15px;color:#86a6ff;font-weight:500;margin:6px 2px 12px;line-height:1.35}
  .panel{border-radius:16px;padding:12px 14px;background:linear-gradient(160deg,rgba(28,46,96,.85),rgba(16,28,62,.85));
    border:1px solid rgba(125,155,255,.24);margin-top:10px}
  .ph{font-size:12.5px;color:#9db0da;text-transform:uppercase;letter-spacing:.4px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:8px}
  .muted{color:#9db0da;font-size:14px;padding:6px 0}
  .kv{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px}
  .k{border-radius:14px;padding:10px 12px;background:rgba(10,20,48,.55);border:1px solid rgba(125,155,255,.18);min-width:0}
  .k .l{font-size:12px;color:#9db0da}
  .k .v{font-size:17px;font-weight:700;margin-top:2px;overflow-wrap:break-word}
  .tl{position:relative;display:flex;height:16px;border-radius:8px;overflow:hidden;background:#1a2547}
  .tl span{display:block;height:100%}
  .tl .s-parked{background:#3a4e86}.tl .s-driving{background:linear-gradient(90deg,#35c47c,#2fd3a0)}
  .tl .s-offline{background:#5d6378}.tl .s-none{background:transparent}
  .axis{display:flex;justify-content:space-between;font-size:11px;color:#8ea0c8;margin-top:5px}
  .axis.abs{position:relative;display:block;height:14px}
  .axis.abs span{position:absolute;top:0;white-space:nowrap}
  .leg{display:flex;flex-wrap:wrap;gap:14px;font-size:12px;color:#b9c6e6;margin-top:8px}
  .leg i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
  .it{display:flex;align-items:center;gap:10px;padding:9px 0;border-top:1px solid rgba(125,155,255,.14)}
  .it:first-of-type{border-top:0}
  .it ha-icon{flex:none;--mdc-icon-size:20px;color:#5a86ff}
  .it .a{flex:1;min-width:0;font-size:14px}
  .it .a small{display:block;color:#9db0da;font-size:12px;margin-top:1px}
  .it .b{flex:none;font-size:14px;font-weight:700}
  .it.tap{cursor:pointer;border-radius:10px;outline:none}
  .it.tap:hover .a{color:#dfe8ff}
  .it.tap:focus-visible{box-shadow:0 0 0 2px #6f95ff}
  .it .gi{--mdc-icon-size:16px;color:#7f93c4}
  .it.home ha-icon:first-child{color:#35c47c}
  .it.unnamed ha-icon:first-child{color:#9aa4b8}
  .days{display:flex;flex-wrap:wrap;gap:6px;margin:2px 2px 4px}
  .days button{font:inherit;font-size:13px;font-weight:600;padding:7px 11px;border-radius:14px;cursor:pointer;color:#cfd6e4;
    background:rgba(10,20,48,.55);border:1px solid rgba(125,155,255,.24)}
  .days button.on{color:#fff;background:linear-gradient(160deg,#4b7cff,#1f46c8);border-color:rgba(160,190,255,.55)}
  .days button:focus-visible,.lnk:focus-visible{outline:none;box-shadow:0 0 0 2px #6f95ff}
  .lnk{font:inherit;display:flex;align-items:center;gap:2px;padding:2px 0 2px 6px;border:0;background:none;cursor:pointer;
    color:#8fb0ff;font-size:12.5px;font-weight:600;text-transform:none;letter-spacing:0}
  .lnk ha-icon{--mdc-icon-size:16px}
  .note{color:#8ea0c8;font-size:12.5px;line-height:1.45;margin:10px 2px 0}
  .srow{padding:10px 0;border-top:1px solid rgba(125,155,255,.14)}
  .ph + .srow{border-top:0;padding-top:2px}
  .stop{display:flex;align-items:center;gap:10px}
  .slab{flex:1;min-width:0;font-size:14.5px;font-weight:600;line-height:1.3}
  .ssel{font:inherit;font-size:14px;color:#e6ecfb;background:rgba(10,20,48,.55);border:1px solid rgba(125,155,255,.3);border-radius:10px;
    padding:7px 8px;color-scheme:dark;max-width:52%}
  .ssel option{color:#111;background:#fff}
  .scol{width:46px;height:32px;padding:2px;border:1px solid rgba(125,155,255,.3);border-radius:9px;background:rgba(10,20,48,.55);cursor:pointer}
  .sval{font-size:14px;font-weight:700;color:#e6ecfb;text-align:right;max-width:55%}
  .ib{flex:none;width:32px;height:32px;border-radius:16px;display:flex;align-items:center;justify-content:center;padding:0;cursor:pointer;
    background:rgba(255,255,255,.06);border:1px solid rgba(160,190,255,.22);color:#9db8ff}
  .ib.on{background:rgba(75,124,255,.35);color:#fff}
  .ib ha-icon{--mdc-icon-size:18px}
  .sinfo{margin-top:8px;font-size:13px;line-height:1.5;color:#c3cfea;background:rgba(10,20,48,.5);border-radius:10px;padding:9px 11px}
  .sinfo[hidden]{display:none}
  .tog{position:relative;flex:none;width:52px;height:30px;border-radius:15px;border:1px solid rgba(160,190,255,.35);background:#3a4566;cursor:pointer;padding:0}
  .tog::after{content:'';position:absolute;top:4px;left:4px;width:20px;height:20px;border-radius:50%;background:#fff;transition:left .15s ease}
  .tog.on{background:#35c47c;border-color:#8fe8b8}
  .tog.on::after{left:26px}
  .tog:disabled{opacity:.6;cursor:default}
  .ib:focus-visible,.tog:focus-visible,.ssel:focus-visible,.scol:focus-visible{outline:none;box-shadow:0 0 0 2px #6f95ff}
  .acts{display:flex;gap:10px;margin-top:14px}
  .act{font:inherit;flex:1;display:flex;align-items:center;justify-content:center;gap:8px;min-height:46px;padding:6px 10px;border-radius:14px;
    font-size:14px;font-weight:600;color:#e6ecfb;cursor:pointer;
    background:linear-gradient(160deg,rgba(40,64,128,.9),rgba(20,36,80,.9));border:1px solid rgba(140,170,255,.32)}
  .act.pri{background:linear-gradient(160deg,#4b7cff,#1f46c8);border-color:rgba(160,190,255,.55);color:#fff}
  .act ha-icon{--mdc-icon-size:20px}
  .seg{display:flex;gap:4px}
  .seg button{font:inherit;font-size:12px;font-weight:600;padding:5px 9px;border-radius:10px;cursor:pointer;color:#cfd6e4;
    background:rgba(10,20,48,.55);border:1px solid rgba(125,155,255,.24);text-transform:none;letter-spacing:0}
  .seg button.on{color:#fff;background:linear-gradient(160deg,#4b7cff,#1f46c8);border-color:rgba(160,190,255,.55)}
  .chart{position:relative;height:120px}
  .chart svg{display:block;width:100%;height:100%}
  .chart .dot{position:absolute;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;background:#ffb300;border:1.5px solid #fff}
  .mapbox{margin-top:10px;border-radius:14px;overflow:hidden;background:#dfe6ee;min-height:120px;box-shadow:0 0 0 1px rgba(140,165,255,.25);
    --ha-card-border-radius:14px;--ha-card-border-width:0;--ha-card-box-shadow:none;--ha-card-background:transparent}
  .mapbox .none{display:flex;align-items:center;justify-content:center;height:160px;color:#5b6780;font-size:14px}
  .zoom{position:relative;overflow:hidden;background:#000;touch-action:pan-y;cursor:zoom-in}
  .zoom.zoomed{cursor:grab}
  .zoom img{display:block;width:100%;height:auto;max-height:70vh;object-fit:contain;transform-origin:50% 50%;will-change:transform;user-select:none;-webkit-user-drag:none}
  .zoom .hint{position:absolute;right:10px;bottom:10px;font-size:12px;padding:4px 9px;border-radius:10px;background:rgba(0,0,0,.6);color:#cfd6e4;pointer-events:none}
  .zoom.zoomed .hint{display:none}
  .nopic{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;height:180px;color:#8ea0c8;font-size:14px;background:#070b16}
  .nopic ha-icon{--mdc-icon-size:40px;color:#3a4e86}
  .vbox{position:relative;width:100%;aspect-ratio:16/9;max-height:70vh;background:#000;display:flex;align-items:center;justify-content:center;overflow:hidden}
  .vbox.idle{background:radial-gradient(circle at 50% 45%,#16213f,#03050b 70%)}
  .vbox video{display:block;width:100%;height:100%;max-height:70vh;background:#000;object-fit:contain}
  .vmsg{display:flex;flex-direction:column;align-items:center;gap:10px;padding:16px;text-align:center;color:#cfd6e4;font-size:14px;line-height:1.35;max-width:440px}
  .vmsg.err ha-icon{--mdc-icon-size:36px;color:#ff8a80}
  .spin{width:34px;height:34px;border-radius:50%;border:3px solid rgba(160,190,255,.25);border-top-color:#8fb0ff;animation:fl-spin 1s linear infinite}
  @keyframes fl-spin{to{transform:rotate(360deg)}}
  .snd{position:absolute;left:10px;top:10px;font-size:12px;padding:4px 9px;border-radius:10px;background:rgba(0,0,0,.6);color:#cfd6e4;pointer-events:none}
  .playbtn{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:68px;height:68px;border-radius:50%;display:flex;align-items:center;justify-content:center;
    cursor:pointer;padding:0;color:#fff;background:rgba(31,70,200,.85);border:2px solid rgba(200,215,255,.85);box-shadow:0 4px 18px rgba(0,0,0,.5)}
  .playbtn ha-icon{--mdc-icon-size:38px;margin-left:3px}
  .playbtn:focus-visible{outline:none;box-shadow:0 0 0 3px #6f95ff}
  .zoom.zoomed .playbtn{display:none}
  .chs{display:flex;gap:8px;margin-top:12px}
  .chs button{flex:1;font:inherit;font-size:14px;font-weight:700;min-height:40px;border-radius:12px;cursor:pointer;color:#cfd6e4;
    background:rgba(255,255,255,.06);border:1px solid rgba(160,190,255,.25)}
  .chs button.on{color:#fff;background:linear-gradient(160deg,#4b7cff,#1f46c8);border-color:rgba(160,190,255,.55)}
  .chs button:focus-visible{outline:none;box-shadow:0 0 0 2px #6f95ff}
  .it.sel{background:rgba(75,124,255,.18);border-radius:10px;margin:0 -8px;padding-left:8px;padding-right:8px}
  .acts + .acts{margin-top:10px}
  @media (min-width:700px){
    .sheet{left:50%;top:50%;bottom:auto;right:auto;width:min(540px,92vw);height:auto;max-height:86vh;border-radius:22px;
      border:1.5px solid rgba(125,155,255,.45);transform:translate(-50%,-46%);opacity:0;transition:transform .22s ease,opacity .22s ease}
    .open .sheet{transform:translate(-50%,-50%);opacity:1}
    .sheet.dark{width:min(920px,94vw);height:auto;max-height:92vh;border-radius:22px;border:1px solid rgba(125,155,255,.3)}
    .top{cursor:default}
    .grab{display:none}
  }
  @media (prefers-reduced-motion:reduce){.sheet,.scrim{transition:none}}
  `;

  /* ======================================================================
   * The card's own route map, drawn with Leaflet (served by the integration).
   * ==================================================================== */
  const MAP_LIB = '/fleeta/leaflet/';
  const MAP_LIB_VER = '1.9.4';
  let mapLib = null;
  // Load Leaflet once for the page. Another card's Leaflet (window.L) is put back straight after.
  const loadMapLib = () => {
    if (mapLib) return mapLib;
    mapLib = (async () => {
      const before = window.L;
      const css = fetch(MAP_LIB + 'leaflet.css?v=' + MAP_LIB_VER).then((r) => (r.ok ? r.text() : '')).catch(() => '');
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = MAP_LIB + 'leaflet.js?v=' + MAP_LIB_VER;
        s.onload = resolve;
        s.onerror = () => reject(new Error('map library did not load'));
        document.head.appendChild(s);
      });
      const L = window.L;
      if (!L || typeof L.map !== 'function' || L === before) throw new Error('map library not found');
      if (typeof L.noConflict === 'function') L.noConflict();
      return { L, css: await css };
    })();
    mapLib.catch(() => { mapLib = null; });
    return mapLib;
  };

  const MAP_CSS = `
  .rmhost{position:relative}
  .rmap{width:100%;aspect-ratio:16/10;min-height:180px;background:#dfe6ee;z-index:0}
  .rmap.dark{background:#1d2230}
  .rmap .leaflet-control-attribution{font-size:9px;line-height:1.3;max-width:78%;padding:1px 5px;background:rgba(255,255,255,.72);color:#333}
  .rmap.dark .leaflet-control-attribution{background:rgba(20,24,36,.75);color:#c9d1e6}
  .rmap.dark .leaflet-control-attribution a{color:#9db8ff}
  .rmap .leaflet-control-zoom a{width:30px;height:30px;line-height:30px;font-size:18px}
  .car-pin{width:34px;height:34px;border-radius:50%;display:flex;align-items:center;justify-content:center;cursor:pointer;
    background:linear-gradient(160deg,#4b7cff,#1f46c8);border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.45)}
  .car-pin ha-icon{--mdc-icon-size:20px;color:#fff}
  .trace-car{width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;
    border:2px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.55);transition:background-color .2s ease}
  .trace-car ha-icon{--mdc-icon-size:13px;color:#fff}
  .tlabel{position:absolute;top:8px;right:8px;z-index:500;display:flex;align-items:center;gap:6px;padding:5px 10px;border-radius:12px;
    font:600 12.5px/1.2 var(--ha-font-family-body,Roboto,sans-serif);color:#fff;background:rgba(8,14,30,.78);pointer-events:none}
  .tlabel[hidden]{display:none}
  .tlabel i{display:inline-block;width:10px;height:10px;border-radius:50%;border:1.5px solid #fff}
  .rnote{position:absolute;left:8px;bottom:22px;z-index:500;padding:4px 9px;border-radius:10px;font:500 12px/1.3 var(--ha-font-family-body,Roboto,sans-serif);
    color:#fff;background:rgba(8,14,30,.72);pointer-events:none}
  .rnote[hidden]{display:none}
  `;

  const ARROW_GAP_PX = 70;
  const MAX_ARROWS = 160;
  const STOP_PLAY_S = 0.9;
  const END_HOLD_S = 1.5;

  class RouteMap {
    constructor(L, host, css, opts) {
      this.L = L;
      this.host = host;
      this.opts = opts || {};
      const root = host.getRootNode();
      if (root && root.appendChild && !(root.querySelector && root.querySelector('style[data-fleeta-map]'))) {
        const st = document.createElement('style');
        st.setAttribute('data-fleeta-map', '');
        st.textContent = (css || '') + MAP_CSS;
        root.appendChild(st);
      }
      host.textContent = '';
      host.classList.add('rmhost');
      this.box = mk('div', 'rmap');
      this.label = mk('div', 'tlabel');
      this.label.hidden = true;
      this.note = mk('div', 'rnote');
      this.note.hidden = true;
      add(host, this.box, this.label, this.note);
      this.map = L.map(this.box, { zoomControl: true, attributionControl: true, preferCanvas: true, scrollWheelZoom: false, zoomSnap: 0.5, tap: false });
      this.map.attributionControl.setPrefix(false);
      this.render = L.canvas({ padding: 0.4 });
      this.zones = L.layerGroup().addTo(this.map);
      this.lines = L.layerGroup().addTo(this.map);
      this.arrows = L.layerGroup().addTo(this.map);
      this.map.setView([52, 0], 5);
      this.map.on('moveend', () => this._drawArrows());
      this.segs = [];
      this.colour = ROUTE_COLOUR;
      if (typeof ResizeObserver !== 'undefined') {
        this.ro = new ResizeObserver(() => { if (this.map) this.map.invalidateSize({ pan: false }); });
        this.ro.observe(this.box);
      }
    }

    destroy() {
      this.trace(false);
      if (this.ro) this.ro.disconnect();
      if (this.onToken) tileState.listeners.delete(this.onToken);
      if (this.map) this.map.remove();
      this.map = null;
    }

    // The map pictures (src from tileSource) and their colours.
    setLook(look, darkTheme, src) {
      if (!this.map) return;
      const key = look === 'auto' ? (darkTheme ? 'dark' : 'colorful') : (LOOKS[look] ? look : 'light');
      if (src && src.url && src.url !== this.tileUrl) {
        this.tileUrl = src.url;
        if (this.tiles) this.tiles.remove();
        this.tiles = this.L.tileLayer(src.url, { token: src.token || '', maxNativeZoom: 19, maxZoom: 20, attribution: OSM_CREDIT }).addTo(this.map);
        this.tiles.bringToBack();
        if (!this.onToken) {
          // A new token: draw the pictures again with it.
          this.onToken = (token) => { if (this.tiles) { this.tiles.options.token = token; this.tiles.redraw(); } };
          tileState.listeners.add(this.onToken);
        }
        // A refused picture usually means an old token: ask for a new one (at most every 30 seconds).
        this.tiles.on('tileerror', () => {
          if (!tileState.hass || Date.now() - tileState.lastRenew < 30000) return;
          tileState.lastRenew = Date.now();
          renewTileToken(tileState.hass).catch(() => { /* try again later */ });
        });
      }
      if (key === this.lookKey) return;
      this.lookKey = key;
      const t = LOOKS[key];
      this.map.getPane('tilePane').style.filter = t.filter || '';
      this.box.classList.toggle('dark', !!t.dark);
    }

    // Your zones, faintly: home green, the others orange.
    setZones(list) {
      const key = JSON.stringify(list);
      if (key === this.zonesKey || !this.map) return;
      this.zonesKey = key;
      this.zones.clearLayers();
      list.forEach((z) => {
        this.L.circle([z.lat, z.lon], { renderer: this.render, radius: z.r, color: z.home ? '#35c47c' : '#ff9800', weight: 1, opacity: 0.7, fillOpacity: 0.07, interactive: false }).addTo(this.zones);
      });
    }

    // The car where it is now (today only).
    setCar(pos, title) {
      if (!this.map) return;
      if (!pos) { if (this.car) { this.car.remove(); this.car = null; } return; }
      if (!this.car) {
        const el = add(mk('div', 'car-pin'), mkIcon('mdi:car'));
        el.title = title || '';
        this.car = this.L.marker([pos.lat, pos.lon], { icon: this.L.divIcon({ html: el, className: '', iconSize: [34, 34], iconAnchor: [17, 17] }), zIndexOffset: 1000, keyboard: false });
        this.car.on('click', () => { if (this.opts.onCar) this.opts.onCar(); });
        this.car.addTo(this.map);
      } else this.car.setLatLng([pos.lat, pos.lon]);
      this.carPos = pos;
    }

    showNote(text) {
      this.note.textContent = text || '';
      this.note.hidden = !text;
    }

    // segments: [{kind: 'track'|'road'|'line', points: [[ms, lat, lon], ...]}]
    setRoute(segments, colour, fit) {
      if (!this.map) return;
      const segs = (segments || []).filter((s) => s && Array.isArray(s.points) && s.points.length);
      // The same route again (a refresh with nothing new): leave the drawing and Trace as they are.
      const sig = (colour || ROUTE_COLOUR) + '|' + segs.map((s) => s.kind + ':' + s.points.length + ':' + s.points[0][0] + ':' + s.points[s.points.length - 1][0]).join(',');
      if (sig === this.sig) { if (fit) this.fit(); return; }
      this.sig = sig;
      this.segs = segs;
      this.colour = colour || ROUTE_COLOUR;
      let t0 = Infinity, t1 = -Infinity;
      this.segs.forEach((s) => s.points.forEach((p) => { if (p[0] < t0) t0 = p[0]; if (p[0] > t1) t1 = p[0]; }));
      this.t0 = isFinite(t0) ? t0 : 0;
      this.t1 = isFinite(t1) ? t1 : 0;
      const base = rgbOf(this.colour);
      this.full = base;
      this.pale = mixRgb(base, [255, 255, 255], 0.75);
      const credit = this.segs.some((s) => s.kind === 'road');
      if (credit !== this.roadCredit) {
        if (credit) this.map.attributionControl.addAttribution(ROAD_CREDIT);
        else this.map.attributionControl.removeAttribution(ROAD_CREDIT);
        this.roadCredit = credit;
      }
      this._drawLines();
      this._drawArrows();
      if (fit) this.fit();
      // Roads filled in while Trace plays: carry on from the same moment.
      if (this.traceOn) this._startTrace(true);
    }

    fit() {
      if (!this.map) return;
      const pts = this.segs.flatMap((s) => s.points.map((p) => [p[1], p[2]]));
      if (this.carPos) pts.push([this.carPos.lat, this.carPos.lon]);
      if (pts.length > 1) this.map.fitBounds(pts, { padding: [24, 24], maxZoom: 16 });
      else if (pts.length === 1) this.map.setView(pts[0], 15);
    }

    _colAt(t) {
      const f = this.t1 > this.t0 ? Math.max(0, Math.min(1, (t - this.t0) / (this.t1 - this.t0))) : 1;
      return rgbText(mixRgb(this.pale, this.full, Math.pow(f, 0.85)));
    }

    _drawLines() {
      this.lines.clearLayers();
      const L = this.L;
      this.segs.forEach((seg) => {
        const pts = seg.points;
        const guess = seg.kind !== 'track';
        // Short pieces, so the colour can darken along the way.
        const size = guess ? Math.max(2, pts.length) : 6;
        for (let i = 0; i < pts.length - 1; i += size - 1) {
          const piece = pts.slice(i, i + size);
          if (piece.length < 2) break;
          L.polyline(piece.map((p) => [p[1], p[2]]), {
            renderer: this.render, color: this._colAt(piece[Math.floor(piece.length / 2)][0]), weight: 4, opacity: 0.95,
            dashArray: guess ? '7 7' : null, lineCap: guess ? 'butt' : 'round', lineJoin: 'round', interactive: false,
          }).addTo(this.lines);
        }
      });
      const first = this.segs.length ? this.segs[0].points[0] : null;
      if (first) {
        L.circleMarker([first[1], first[2]], { renderer: this.render, radius: 4, color: '#ffffff', weight: 1.5, fillColor: this._colAt(first[0]), fillOpacity: 1, interactive: false }).addTo(this.lines);
      }
    }

    // Small arrows along the route showing the way the car went, spaced on the screen, redrawn on zoom.
    _drawArrows() {
      if (!this.map) return;
      this.arrows.clearLayers();
      const L = this.L, map = this.map;
      const size = map.getSize();
      let count = 0;
      // Spaced along the whole route, carrying on from one piece to the next.
      let left = ARROW_GAP_PX / 2;
      this.segs.forEach((seg) => {
        const pts = seg.points;
        for (let i = 0; i < pts.length - 1 && count < MAX_ARROWS; i += 1) {
          const a = map.latLngToContainerPoint([pts[i][1], pts[i][2]]);
          const b = map.latLngToContainerPoint([pts[i + 1][1], pts[i + 1][2]]);
          const dx = b.x - a.x, dy = b.y - a.y;
          const len = Math.hypot(dx, dy);
          if (len < 0.5) continue;
          let pos = left;
          const ux = dx / len, uy = dy / len;
          while (pos <= len && count < MAX_ARROWS) {
            const x = a.x + ux * pos, y = a.y + uy * pos;
            if (x > -20 && y > -20 && x < size.x + 20 && y < size.y + 20) {
              const t = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * (pos / len);
              const corners = [[x + ux * 5, y + uy * 5], [x - ux * 4 + uy * 4, y - uy * 4 - ux * 4], [x - ux * 4 - uy * 4, y - uy * 4 + ux * 4]];
              L.polygon(corners.map((q) => map.containerPointToLatLng(L.point(q[0], q[1]))), {
                renderer: this.render, color: '#ffffff', weight: 1, opacity: 0.9, fillColor: this._colAt(t), fillOpacity: 1, interactive: false,
              }).addTo(this.arrows);
              count += 1;
            }
            pos += ARROW_GAP_PX;
          }
          left = pos - len;
        }
      });
    }

    /* ----- Trace: a small car drives the route in time order, again and again ----- */
    trace(on, colours, label) {
      this.traceOn = !!on;
      if (colours) this.traceCol = colours;
      if (label) this.traceText = label;
      if (!on) {
        if (this.raf) cancelAnimationFrame(this.raf);
        this.raf = null;
        this.traceStart = null;
        if (this.tcar) { this.tcar.remove(); this.tcar = null; }
        this.label.hidden = true;
        return;
      }
      this._startTrace();
    }

    _timeline() {
      const spans = [];
      this.segs.forEach((seg) => {
        const guess = seg.kind !== 'track';
        for (let i = 0; i < seg.points.length - 1; i += 1) {
          const a = seg.points[i], b = seg.points[i + 1];
          const sec = Math.max(0, (b[0] - a[0]) / 1000);
          const m = metres(a[1], a[2], b[1], b[2]);
          const state = guess ? 'guess' : m < 30 && sec > 60 ? 'stopped' : 'moving';
          const last = spans[spans.length - 1];
          if (state === 'stopped' && last && last.state === 'stopped') { last.t1 = b[0]; last.b = b; continue; }
          spans.push({ state, t0: a[0], t1: b[0], a, b, sec });
        }
      });
      spans.sort((x, y) => x.t0 - y.t0);
      const moving = spans.filter((x) => x.state !== 'stopped').reduce((n, x) => n + x.sec, 0);
      const playMoving = Math.max(8, Math.min(45, moving / 240));
      const scale = moving > 0 ? playMoving / moving : 0;
      let at = 0;
      spans.forEach((x) => {
        x.p0 = at;
        at += x.state === 'stopped' ? STOP_PLAY_S : x.sec * scale;
        x.p1 = at;
      });
      return { spans, total: at };
    }

    _startTrace(keep) {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = null;
      this.tl = this._timeline();
      if (!this.tl.spans.length || !this.map) {
        this.label.hidden = false;
        this.label.textContent = 'Nothing to trace for this time';
        if (this.tcar) { this.tcar.remove(); this.tcar = null; }
        return;
      }
      if (!this.tcar) {
        this.tcarEl = add(mk('div', 'trace-car'), mkIcon('mdi:car'));
        this.tcar = this.L.marker([this.tl.spans[0].a[1], this.tl.spans[0].a[2]], {
          icon: this.L.divIcon({ html: this.tcarEl, className: '', iconSize: [22, 22], iconAnchor: [11, 11] }), zIndexOffset: 2000, interactive: false, keyboard: false,
        }).addTo(this.map);
      }
      this.label.hidden = false;
      if (!keep || !this.traceStart) this.traceStart = performance.now();
      const startAt = this.traceStart;
      const loop = (now) => {
        if (!this.traceOn || !this.map) return;
        const tl = this.tl;
        let p = ((now - startAt) / 1000) % (tl.total + END_HOLD_S);
        if (p > tl.total) p = tl.total;
        let lo = 0, hi = tl.spans.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (tl.spans[mid].p1 < p) lo = mid + 1; else hi = mid; }
        const s = tl.spans[lo];
        const f = s.p1 > s.p0 ? Math.max(0, Math.min(1, (p - s.p0) / (s.p1 - s.p0))) : 1;
        const lat = s.state === 'stopped' ? s.b[1] : s.a[1] + (s.b[1] - s.a[1]) * f;
        const lon = s.state === 'stopped' ? s.b[2] : s.a[2] + (s.b[2] - s.a[2]) * f;
        this.tcar.setLatLng([lat, lon]);
        const col = (this.traceCol || TRACE_COLOURS)[s.state] || TRACE_COLOURS.moving;
        if (this.tcarEl.style.backgroundColor !== col) this.tcarEl.style.backgroundColor = col;
        const t = s.t0 + (s.t1 - s.t0) * f;
        const text = (this.traceText ? this.traceText(t) : new Date(t).toTimeString().slice(0, 5)) + ' · ' + (s.state === 'stopped' ? 'Stopped' : s.state === 'guess' ? 'Guessed' : 'Moving');
        if (this.lastLabel !== text + col) {
          this.lastLabel = text + col;
          this.label.textContent = '';
          const dot = mk('i');
          dot.style.background = col;
          add(this.label, dot, document.createTextNode(text));
        }
        this.raf = requestAnimationFrame(loop);
      };
      this.raf = requestAnimationFrame(loop);
    }
  }

  class FleetaCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this._config = null;
      this._mapCfg = '';
      this._hist = {};
      this._sheet = null;
      this._rm = null;          // the route map
      this._route = null;       // the last route asked for: {key, at, data}
      this._dayPick = null;     // null = today (follows midnight), else 'YYYY-MM-DD'
      this._trace = false;
      this._prefs = null;       // this person's own settings (saved in Home Assistant)
      this._onPrefs = (e) => { if (e.detail && e.detail.from !== this) { this._prefs = e.detail.prefs; this._prefsChanged(); } };
    }

    static getStubConfig(hass) {
      const tracker = FleetaCard._firstTracker(hass);
      return Object.assign({}, DEFAULTS, tracker ? { entity: tracker } : {});
    }

    static getConfigForm() {
      const LABELS = {
        entity: 'Car (FLEETA dashcam)',
        name: 'Name (leave empty to use the car name)',
        place: 'Place shown under the name',
        hours_to_show: 'Hours of route shown',
        map_style: 'Map colours',
        trail_color: 'Route colour',
        trace_moving_color: 'Trace: moving',
        trace_stopped_color: 'Trace: stopped',
        trace_guess_color: 'Trace: guessed or unknown',
        trail_buttons: 'Show the day, hours, Trace and settings controls',
        show_map: 'Show the map',
        show_links: 'Show the Footage, Places stopped and FLEETA app buttons',
        places_path: 'Your own stops page (optional)',
      };
      const HELP = {
        place: 'Street and town looks the position up on OpenStreetMap, so the position is sent to them.',
        hours_to_show: 'How much of the day the route shows when the card opens. It never goes back past midnight.',
        trail_color: 'The latest drive is drawn in this colour, earlier ones in paler shades of it. Red if not set.',
        trail_buttons: 'A date to look back at, the hours to show, Trace (a small car drives the route) and the FLEETA settings screen.',
        map_style: 'The OpenStreetMap map in Light, Colourful, Grey or Dark colours, or following your theme.',
        trace_moving_color: 'The Trace car\'s colour while the car is moving. Green if not set.',
        trace_stopped_color: 'The Trace car\'s colour while the car is stopped. Red if not set.',
        trace_guess_color: 'The Trace car\'s colour where the position is guessed (camera offline) or unknown. Yellow if not set.',
        show_links: 'Live and Recorded open the FLEETA website. Places stopped lists where the car stopped over the last 7 days. FLEETA app opens the App Store on iPhone and Google Play on Android.',
        places_path: 'Places stopped works out the stops for you, with nothing to set up. Only if you keep your own dashboard page of stops, put its address here (for example /dashboard-home/stops) and the Places stopped screen gets a button to open it.',
      };
      return {
        schema: [
          { name: 'entity', selector: { entity: { domain: 'device_tracker', integration: 'fleeta' } } },
          { name: 'name', selector: { text: {} } },
          { name: 'place', selector: { select: { mode: 'dropdown', options: [
            { value: 'zone', label: 'Zone (Home, Work or Away)' },
            { value: 'address', label: 'Street and town (OpenStreetMap)' },
          ] } } },
          { name: '', type: 'grid', schema: [
            { name: 'hours_to_show', selector: { select: { mode: 'dropdown', options: HOUR_CHOICES.map((h) => ({ value: String(h), label: hourText(h) })) } } },
            { name: 'map_style', selector: { select: { mode: 'dropdown', options: LOOK_CHOICES.map(([value, label]) => ({ value, label })) } } },
          ] },
          { name: 'trail_color', selector: { color_rgb: {} } },
          { name: 'trace_moving_color', selector: { color_rgb: {} } },
          { name: 'trace_stopped_color', selector: { color_rgb: {} } },
          { name: 'trace_guess_color', selector: { color_rgb: {} } },
          { name: 'trail_buttons', selector: { boolean: {} } },
          { name: 'show_map', selector: { boolean: {} } },
          { name: 'show_links', selector: { boolean: {} } },
          { name: 'places_path', selector: { text: {} } },
        ],
        computeLabel: (s) => LABELS[s.name],
        computeHelper: (s) => HELP[s.name],
      };
    }

    static _firstTracker(hass) {
      if (!hass) return null;
      const e = Object.values(hass.entities || {}).find((x) => x.platform === 'fleeta' && x.entity_id.startsWith('device_tracker.'));
      if (e) return e.entity_id;
      const s = Object.keys(hass.states || {}).find((id) => id.startsWith('device_tracker.') && /fleeta/i.test(String((hass.states[id].attributes || {}).attribution || '')));
      return s || null;
    }

    setConfig(config) {
      if (!config || typeof config !== 'object') throw new Error('FLEETA card: invalid configuration');
      const c = Object.assign({}, DEFAULTS, config);
      c.hours_to_show = toHours(c.hours_to_show);
      if (!['zone', 'address'].includes(c.place)) c.place = 'zone';
      // Map styles from earlier versions (Home Assistant's own map) become the nearest look.
      if (!LOOKS[c.map_style] && c.map_style !== 'auto') {
        let look = OLD_LOOKS[c.map_style] || 'light';
        if (look === 'light' && (c.map_theme === 'dark' || c.map_theme === 'auto')) look = c.map_theme;
        c.map_style = look;
      }
      c.trail_color = toColour(c.trail_color);
      c.trace_moving_color = toColour(c.trace_moving_color);
      c.trace_stopped_color = toColour(c.trace_stopped_color);
      c.trace_guess_color = toColour(c.trace_guess_color);
      c.trail_buttons = c.trail_buttons !== false;
      c.show_links = c.show_links !== false;
      c.places_path = toPath(c.places_path);
      this._config = c;
      this._built = false;
      this._mapCfg = '';
      this._map = null;
      if (this._rm) { this._rm.destroy(); this._rm = null; }
      this._forgetRoute();
      this._trailPick = null;
      this._closeSheet(true);
      if (this._hass) this._render(true);
    }

    set hass(h) {
      this._hass = h;
      this._render(false);
      this._sheetHass();
    }

    getCardSize() {
      const c = this._config || DEFAULTS;
      return (c.show_map === false ? 4 : 9) + (c.show_links === false ? 0 : 3);
    }
    getGridOptions() { return { columns: 12, min_columns: 6, rows: 'auto' }; }

    connectedCallback() {
      clearTimeout(this._dropTimer);
      clearInterval(this._timer);
      // keep "5 min ago" style times fresh
      this._timer = setInterval(() => this._render(true), 30000);
      this._watchSize();
      window.addEventListener('fleeta-prefs', this._onPrefs);
      if (this._hass && this._config) this._render(true);
    }
    disconnectedCallback() {
      clearInterval(this._timer);
      this._timer = null;
      if (this._ro) this._ro.disconnect();
      // Trace stops while the card is not on screen, and carries on when it is back.
      if (this._rm) this._rm.trace(false);
      window.removeEventListener('fleeta-prefs', this._onPrefs);
      this._closeSheet(true);
      clearTimeout(this._pendTimer);
      // Gone for good, not just moved on the page: free the map.
      clearTimeout(this._dropTimer);
      this._dropTimer = setTimeout(() => {
        if (this.isConnected || !this._rm) return;
        this._rm.destroy();
        this._rm = null;
        this._mapPlaced = false;
        this._forgetRoute();
      }, 10000);
    }
    // Forget the route shown and any answer still on its way.
    _forgetRoute() {
      this._route = null;
      this._routeBusy = null;
      this._routeSeq = (this._routeSeq || 0) + 1;
      this._pendTries = 0;
      clearTimeout(this._pendTimer);
    }

    /* ---------- this person's own settings (the FLEETA settings screen) ---------- */
    // Kept in Home Assistant for the signed-in person, so they follow them to every device.
    static _cleanPrefs(v) {
      const p = {};
      if (!v || typeof v !== 'object') return p;
      if (LOOKS[v.look] || v.look === 'auto') p.look = v.look;
      if (hexOk(v.colour)) p.colour = v.colour.toLowerCase();
      if (HOUR_CHOICES.includes(v.hours)) p.hours = v.hours;
      ['moving', 'stopped', 'guess'].forEach((k) => { if (hexOk(v[k])) p[k] = v[k].toLowerCase(); });
      return p;
    }
    async _loadPrefs() {
      if (this._prefsAsked || !this._hass) return;
      this._prefsAsked = true;
      let v = null;
      try {
        const r = await this._hass.callWS({ type: 'frontend/get_user_data', key: PREFS_KEY });
        v = r ? r.value : null;
      } catch (e) {
        try { v = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null'); } catch (e2) { v = null; }
      }
      this._prefs = FleetaCard._cleanPrefs(v);
      this._prefsChanged();
    }
    async _savePrefs(next) {
      this._prefs = FleetaCard._cleanPrefs(next);
      window.dispatchEvent(new CustomEvent('fleeta-prefs', { detail: { prefs: this._prefs, from: this } }));
      this._prefsChanged();
      try {
        await this._hass.callWS({ type: 'frontend/set_user_data', key: PREFS_KEY, value: this._prefs });
      } catch (e) {
        try { localStorage.setItem(PREFS_KEY, JSON.stringify(this._prefs)); } catch (e2) { /* nowhere to keep it */ }
      }
    }
    _prefsChanged() {
      if (this._hass && this._config) this._render(true);
      this._fillSheet(true);
    }
    // What this person sees: their own settings over the card's.
    _eff() {
      const c = this._config || DEFAULTS;
      const p = this._prefs || {};
      return {
        look: p.look || c.map_style || 'light',
        colour: p.colour || (c.trail_color ? toHex(c.trail_color) : ROUTE_COLOUR),
        hours: HOUR_CHOICES.includes(p.hours) ? p.hours : c.hours_to_show,
        trace: {
          moving: p.moving || (c.trace_moving_color ? toHex(c.trace_moving_color) : TRACE_COLOURS.moving),
          stopped: p.stopped || (c.trace_stopped_color ? toHex(c.trace_stopped_color) : TRACE_COLOURS.stopped),
          guess: p.guess || (c.trace_guess_color ? toHex(c.trace_guess_color) : TRACE_COLOURS.guess),
        },
      };
    }

    /* ---------- fitting the card's width ---------- */
    // The layout follows the card's own width, so a narrow dashboard column gets the compact layout
    // whatever the screen size.
    _watchSize() {
      const card = this._el && this._el.card;
      if (!card) return;
      if (typeof ResizeObserver !== 'undefined') {
        if (!this._ro) this._ro = new ResizeObserver(() => this._sizeClass());
        this._ro.disconnect();
        this._ro.observe(card);
      }
      this._sizeClass();
    }
    _sizeClass() {
      const card = this._el && this._el.card;
      const w = card ? card.getBoundingClientRect().width : 0;
      if (!w) return;
      card.classList.toggle('sz-m', w <= 480);
      card.classList.toggle('sz-s', w <= 360);
      this._fit();
    }
    // A value drops a size and may use two lines when it is long or does not fit on one line.
    _fit() {
      const el = this._el;
      if (!el || !el.statusVal) return;
      [el.statusVal, el.speedVal, el.gpsVal, el.tripVal, el.eventVal].forEach((v) => {
        v.classList.remove('long');
        if (v.textContent.length > 12 || (v.clientWidth && v.scrollWidth > v.clientWidth + 1)) v.classList.add('long');
      });
    }

    /* ---------- finding the car's entities ---------- */
    _tracker() {
      const h = this._hass;
      const id = (this._config && this._config.entity) || FleetaCard._firstTracker(h);
      return id && h.states[id] ? id : null;
    }
    _related(trackerId) {
      const h = this._hass;
      const out = {};
      const reg = h.entities || {};
      const dev = reg[trackerId] && reg[trackerId].device_id;
      const want = {
        status: ['sensor', 'status'],
        speed: ['sensor', 'speed'],
        gps: ['sensor', 'last_gps_fix'],
        conn: ['binary_sensor', 'cloud_connection'],
        event: ['event', 'dashcam_event'],
        trip: ['sensor', 'last_trip'],
        picture: ['image', 'last_event_picture'],
      };
      const mine = dev ? Object.values(reg).filter((x) => x.device_id === dev) : [];
      Object.keys(want).forEach((k) => {
        const [domain, key] = want[k];
        let hit = mine.find((x) => x.entity_id.startsWith(domain + '.') && x.translation_key === key);
        if (!hit) hit = mine.find((x) => x.entity_id.startsWith(domain + '.') && x.entity_id.endsWith('_' + key));
        if (!hit && !dev) {
          const base = trackerId.split('.')[1];
          const guess = domain + '.' + base + '_' + key;
          if (h.states[guess]) hit = { entity_id: guess };
        }
        if (hit && h.states[hit.entity_id]) out[k] = hit.entity_id;
      });
      out.device = dev ? (h.devices || {})[dev] : null;
      return out;
    }

    _account() {
      const h = this._hass;
      const out = {};
      const want = { guess_roads: ['switch.', 'guess'], api_calls_used: ['sensor.', 'calls'], update_interval: ['sensor.', 'interval'] };
      Object.values(h.entities || {}).forEach((x) => {
        const w = x.platform === 'fleeta' && want[x.translation_key];
        if (w && x.entity_id.startsWith(w[0]) && h.states[x.entity_id]) out[w[1]] = x.entity_id;
      });
      if (!out.guess && h.states['switch.fleeta_guess_roads_when_offline']) out.guess = 'switch.fleeta_guess_roads_when_offline';
      return out;
    }

    /* ---------- wording, with fallbacks when Home Assistant has no translation ---------- */
    _fmt(s) {
      const h = this._hass;
      try { return h.formatEntityState ? h.formatEntityState(s) : s.state; } catch (e) { return s.state; }
    }
    // Home Assistant's own (translated) wording for a state, or ours when it has none.
    _tr(entityKey, state, fallback) {
      const h = this._hass;
      const base = this._ids && this._ids[entityKey] && h.states[this._ids[entityKey]];
      if (base && h.formatEntityState) {
        try {
          const t = h.formatEntityState(Object.assign({}, base, { state }));
          if (t && t !== state) return clean(t);
        } catch (e) { /* fall back */ }
      }
      return fallback;
    }
    _statusText(state) {
      return this._tr('status', state, STATUS_TEXT[state] || words(state) || '-');
    }
    _zoneText(state) {
      const h = this._hass;
      if (BAD.includes(state) || state == null) return 'Unknown place';
      if (state === 'home') return this._tr('tracker', state, clean(((h.states['zone.home'] || {}).attributes || {}).friendly_name) || 'Home');
      if (state === 'not_home') return this._tr('tracker', state, 'Away');
      return clean(state);
    }
    _stopName(state) {
      return state === 'not_home' ? 'Unnamed stop' : this._zoneText(state);
    }
    _eventText(type) {
      const h = this._hass;
      const ev = this._ids && this._ids.event && h.states[this._ids.event];
      if (ev && h.formatEntityAttributeValue) {
        try {
          const t = h.formatEntityAttributeValue(Object.assign({}, ev, { attributes: Object.assign({}, ev.attributes, { event_type: type }) }), 'event_type');
          if (t && t !== type) return clean(t);
        } catch (e) { /* fall back */ }
      }
      return EVENT_TEXT[type] || clean(words(type)) || 'Event';
    }
    _zoneAt(lat, lon) {
      const hit = this._zoneHit(lat, lon);
      return hit ? hit.name : null;
    }
    // The smallest of your zones that a position is in, with its radius in metres.
    _zoneHit(lat, lon) {
      const h = this._hass;
      if (lat === null || lon === null || !isFinite(lat) || !isFinite(lon)) return null;
      let best = null;
      Object.keys(h.states).forEach((id) => {
        if (!id.startsWith('zone.')) return;
        const a = h.states[id].attributes || {};
        if (a.latitude == null || a.longitude == null || !isFinite(a.latitude) || !isFinite(a.longitude)) return;
        const r = Number(a.radius) || 0;
        if (metres(lat, lon, a.latitude, a.longitude) <= r && (!best || r < best.r)) {
          best = { id, r, name: id === 'zone.home' ? this._zoneText('home') : clean(a.friendly_name) || words(id.slice(5)) };
        }
      });
      return best;
    }
    // Distance and speed values, rounded the way a person would say them.
    _numText(s, dp) {
      const n = Number(s && s.state);
      const unit = (s && s.attributes && s.attributes.unit_of_measurement) || '';
      if (!isFinite(n)) return this._fmt(s);
      return num(this._hass, n, dp) + (unit ? ' ' + unit : '');
    }

    /* ---------- building ---------- */
    _build() {
      this._built = true;
      const root = this.shadowRoot;
      root.innerHTML = '';
      const style = document.createElement('style');
      style.textContent = CSS;
      const card = document.createElement('ha-card');
      card.innerHTML = `
        <div class="head" role="button" tabindex="0">
          <div class="badge"><ha-icon icon="mdi:car"></ha-icon></div>
          <div class="sep"></div>
          <div class="who"><div class="name"></div><div class="place"></div></div>
          <div class="pill"><ha-icon icon="mdi:cloud-check-outline"></ha-icon><span></span></div>
        </div>
        <div class="map"></div>
        <div class="trail ctl" role="group" aria-label="Route">
          <label class="pick p-day" title="Day to show"><ha-icon icon="mdi:calendar-month-outline"></ha-icon><input type="date" aria-label="Day to show"></label>
          <label class="pick p-hrs" title="Hours of the day to show"><ha-icon icon="mdi:clock-outline"></ha-icon><select aria-label="Hours of the day to show"></select></label>
          <button class="tb t-trace" type="button" aria-pressed="false" title="Trace: a small car drives the route"><ha-icon icon="mdi:play"></ha-icon><span>Trace</span></button>
          <button class="tb sb t-set" type="button" title="FLEETA settings" aria-label="FLEETA settings"><ha-icon icon="mdi:cog-outline"></ha-icon></button>
        </div>
        <div class="links">
          <div class="lrow l-foot">
            <div class="lh"><ha-icon icon="mdi:video"></ha-icon><span>Footage</span></div>
            <a class="go" data-go="live" target="_blank" rel="noopener noreferrer" title="Open the FLEETA website"><ha-icon icon="mdi:video-outline"></ha-icon>Live</a>
            <a class="go" data-go="recorded" target="_blank" rel="noopener noreferrer" title="Open the FLEETA website"><ha-icon icon="mdi:movie-open-outline"></ha-icon>Recorded</a>
          </div>
          <div class="lrow l-car">
            <div class="lh"><ha-icon icon="mdi:map-marker-multiple"></ha-icon><span class="lname"></span></div>
            <button class="go" type="button" data-go="places"><ha-icon icon="mdi:map-marker-outline"></ha-icon>Places stopped</button>
            <a class="go" data-go="app" target="_blank" rel="noopener noreferrer" title="Get or open the FLEETA app"><ha-icon icon="mdi:cellphone"></ha-icon>FLEETA app</a>
          </div>
        </div>
        <div class="tiles">
          <div class="tile t-status" role="button" tabindex="0" aria-haspopup="dialog"><ha-icon icon="mdi:car-brake-parking"></ha-icon><div class="txt"><div class="val"></div><div class="lbl">Status</div></div></div>
          <div class="tile t-speed" role="button" tabindex="0" aria-haspopup="dialog"><ha-icon icon="mdi:speedometer"></ha-icon><div class="txt"><div class="val"></div><div class="lbl">Speed</div></div></div>
          <div class="tile t-gps" role="button" tabindex="0" aria-haspopup="dialog"><ha-icon icon="mdi:crosshairs-gps"></ha-icon><div class="txt"><div class="val"></div><div class="lbl">Last GPS fix</div></div></div>
          <div class="tile t-trip" role="button" tabindex="0" aria-haspopup="dialog"><ha-icon icon="mdi:map-marker-distance"></ha-icon><div class="txt"><div class="val"></div><div class="lbl"></div></div></div>
          <div class="tile wide t-event" role="button" tabindex="0" aria-haspopup="dialog"><div class="pic"><img alt="Dashcam picture of the last event"><span class="expand"><ha-icon icon="mdi:arrow-expand"></ha-icon></span></div><ha-icon class="ic" icon="mdi:cctv"></ha-icon><div class="txt"><div class="val"></div><div class="lbl"></div></div></div>
        </div>
        <div class="msg" hidden></div>
        <div class="ver"></div>`;
      root.append(style, card);
      const q = (s) => card.querySelector(s);
      q('.ver').textContent = 'FLEETA Car v' + VERSION;
      this._el = {
        card, head: q('.head'), name: q('.name'), place: q('.place'), pill: q('.pill'), pillIcon: q('.pill ha-icon'), pillTxt: q('.pill span'),
        map: q('.map'), trail: q('.trail'), links: q('.links'), lname: q('.lname'), carRow: q('.l-car'), tiles: q('.tiles'), msg: q('.msg'), ver: q('.ver'),
        places: q('[data-go="places"]'),
        status: q('.t-status'), statusIcon: q('.t-status ha-icon'), statusVal: q('.t-status .val'),
        speed: q('.t-speed'), speedIcon: q('.t-speed ha-icon'), speedVal: q('.t-speed .val'), speedLbl: q('.t-speed .lbl'),
        gps: q('.t-gps'), gpsVal: q('.t-gps .val'),
        trip: q('.t-trip'), tripVal: q('.t-trip .val'), tripLbl: q('.t-trip .lbl'),
        event: q('.t-event'), eventIcon: q('.t-event .ic'), eventVal: q('.t-event .val'), eventLbl: q('.t-event .lbl'), eventImg: q('.t-event img'),
      };
      const bind = (node, fn) => {
        node.addEventListener('click', fn);
        node.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } });
      };
      bind(this._el.head, () => { const id = this._ids && this._ids.tracker; if (id) this._moreInfo(id); });
      bind(this._el.status, () => this._openSheet('status', this._el.status));
      bind(this._el.gps, () => this._openSheet('status', this._el.gps));
      bind(this._el.speed, () => this._openSheet('speed', this._el.speed));
      bind(this._el.trip, () => this._openSheet('trip', this._el.trip));
      bind(this._el.event, () => this._openSheet('event', this._el.event));
      // Live, Recorded and FLEETA app are real links, so a tap opens them in every browser and in the
      // Home Assistant app. Places stopped is a button that opens the card's own screen.
      card.querySelector('[data-go="live"]').href = FLEETA_WEB;
      card.querySelector('[data-go="recorded"]').href = FLEETA_WEB;
      card.querySelector('[data-go="app"]').href = appLink();
      card.querySelectorAll('.go').forEach((b) => b.addEventListener('click', (e) => {
        e.stopPropagation();
        if (b.getAttribute('data-go') === 'places') this._openSheet('places', b);
      }));
      // Day, hours, Trace and settings under the map.
      const el = this._el;
      el.day = q('.p-day input');
      el.hrs = q('.p-hrs select');
      el.traceBtn = q('.t-trace');
      el.traceIcon = q('.t-trace ha-icon');
      el.setBtn = q('.t-set');
      HOUR_CHOICES.forEach((hrs) => {
        const o = mk('option', '', hourText(hrs));
        o.value = String(hrs);
        el.hrs.appendChild(o);
      });
      el.day.addEventListener('change', () => this._pickDay(el.day.value));
      el.hrs.addEventListener('change', () => this._setTrail(Number(el.hrs.value)));
      el.traceBtn.addEventListener('click', (e) => { e.stopPropagation(); this._toggleTrace(); });
      el.setBtn.addEventListener('click', (e) => { e.stopPropagation(); this._openSheet('settings', el.setBtn); });
      if (this.isConnected) this._watchSize();
    }

    /* ---------- day, hours and Trace ---------- */
    // Hours shown: picked on the card (kept on this device), else this person's or the card's default.
    _trailHours() {
      const base = this._eff().hours;
      if (this._trailBase !== base) {
        this._trailBase = base;
        this._trailPick = trailRead(this._config, base);
      }
      return this._trailPick != null ? this._trailPick : base;
    }
    _paintTrail() {
      const c = this._config;
      const el = this._el;
      if (!el || !el.day) return;
      el.trail.classList.toggle('hide', c.show_map === false || !c.trail_buttons);
      const hrs = String(this._trailHours());
      if (el.hrs.value !== hrs) el.hrs.value = hrs;
      const today = isoDay(Date.now());
      const back = this._dayRange(Math.max(1, Math.min(3650, this._routeDays || 90)));
      el.day.max = today;
      el.day.min = isoDay(back.from);
      if (this.shadowRoot.activeElement !== el.day) el.day.value = this._dayPick || today;
      el.traceBtn.classList.toggle('on', this._trace);
      el.traceBtn.setAttribute('aria-pressed', this._trace ? 'true' : 'false');
      el.traceIcon.setAttribute('icon', this._trace ? 'mdi:stop' : 'mdi:play');
    }
    _setTrail(h) {
      if (!this._config || !HOUR_CHOICES.includes(h)) return;
      this._trailPick = h;
      trailSave(this._config, this._eff().hours, h);
      this._paintTrail();
      const id = this._hass && this._tracker();
      if (id) this._ensureMap(id);
    }
    // A past day to look back at; today (or nothing) follows today, midnight to midnight.
    _pickDay(value) {
      const today = isoDay(Date.now());
      const ok = /^\d{4}-\d{2}-\d{2}$/.test(value || '');
      this._dayPick = ok && value < today ? (value < this._el.day.min ? this._el.day.min : value) : null;
      this._paintTrail();
      const id = this._hass && this._tracker();
      if (id) this._ensureMap(id);
    }
    _toggleTrace() {
      this._trace = !this._trace;
      this._paintTrail();
      if (this._rm) this._rm.trace(this._trace, this._eff().trace, (t) => clock(this._hass, new Date(t)));
    }
    _moreInfo(entityId) {
      // If the dashboard has redrawn this card while a screen was open, ask Home Assistant itself.
      const target = this.isConnected ? this : document.querySelector('home-assistant') || this;
      target.dispatchEvent(new CustomEvent('hass-more-info', { detail: { entityId }, bubbles: true, composed: true }));
    }
    // From a detail screen: close it first, so Home Assistant's own window is not hidden behind it.
    _sheetMoreInfo(entityId) {
      if (!entityId) return;
      this._closeSheet(true);
      this._moreInfo(entityId);
    }
    _navigate(path) {
      if (!toPath(path)) return;
      window.history.pushState(null, '', path);
      window.dispatchEvent(new CustomEvent('location-changed', { detail: { replace: false } }));
    }

    // Home Assistant's own map card, only if the card's own map cannot load.
    _mapConfig(trackerId, hours, zoom) {
      const eff = this._eff();
      const cfg = {
        type: 'map',
        entities: [{ entity: trackerId, label_mode: 'icon', color: eff.colour }],
        hours_to_show: hours,
        theme_mode: eff.look === 'dark' ? 'dark' : eff.look === 'auto' ? 'auto' : 'light',
        default_zoom: zoom,
        auto_fit: true,
        aspect_ratio: '16:10',
      };
      if (eff.look === 'colorful') cfg.map_style = 'colorful';
      return cfg;
    }

    /* ---------- the route map ---------- */
    async _ensureMap(trackerId) {
      const c = this._config;
      const box = this._el.map;
      box.classList.toggle('hide', c.show_map === false);
      if (c.show_map === false) return;
      if (this._rmFailed) { this._ensureHaMap(trackerId); return; }
      if (!this._rm) {
        if (this._rmLoading) return;
        this._rmLoading = true;
        let lib = null;
        try { lib = await loadMapLib(); } catch (e) { lib = null; }
        this._rmLoading = false;
        if (this._rm || !this._el || this._el.map !== box) return;
        try {
          if (!lib) throw new Error('no map library');
          this._rm = new RouteMap(lib.L, box, lib.css, { onCar: () => { const id = this._ids && this._ids.tracker; if (id) this._moreInfo(id); } });
        } catch (e) {
          this._rmFailed = true;
          this._ensureHaMap(trackerId);
          return;
        }
      }
      this._paintMap(trackerId);
    }

    _zoneList() {
      const h = this._hass;
      return Object.keys(h.states).filter((id) => id.startsWith('zone.')).sort().map((id) => {
        const a = h.states[id].attributes || {};
        if (a.passive || a.latitude == null || a.longitude == null || !isFinite(a.latitude) || !isFinite(a.longitude)) return null;
        return { lat: Number(a.latitude), lon: Number(a.longitude), r: Math.max(5, Number(a.radius) || 100), home: id === 'zone.home' };
      }).filter((z) => z);
    }

    _paintMap(trackerId) {
      const h = this._hass;
      const rm = this._rm;
      if (!rm || !h) return;
      const eff = this._eff();
      const darkTheme = !!(h.themes && h.themes.darkMode);
      rm.setLook(eff.look, darkTheme);
      tileSource(h).then((src) => { if (this._rm === rm) rm.setLook(this._eff().look, darkTheme, src); });
      rm.setZones(this._zoneList());
      const a = ((h.states[trackerId] || {}).attributes) || {};
      const live = !this._dayPick && a.latitude != null && a.longitude != null && isFinite(a.latitude) && isFinite(a.longitude);
      rm.setCar(live ? { lat: Number(a.latitude), lon: Number(a.longitude) } : null, this._el.name.textContent || 'Car');
      if (!rm.segs.length && !this._mapPlaced && live) { this._mapPlaced = true; rm.fit(); }
      if (this._route && this._route.data && rm.colour !== eff.colour) rm.setRoute(this._route.data.segments, eff.colour, false);
      rm.traceCol = eff.trace;
      if (this._trace && !rm.traceOn) rm.trace(true, eff.trace, (t) => clock(this._hass, new Date(t)));
      this._loadRoute(trackerId);
    }

    // The time the route covers: the chosen day, the last N hours of it (up to now for today).
    _routeWindow() {
      const hours = this._trailHours();
      if (!hours) return null;
      const now = Date.now();
      const day = this._dayPick ? dayOf(this._dayPick) : this._dayRange(0);
      if (!day) return null;
      const live = !this._dayPick;
      const end = live ? now : Math.min(day.to, now);
      const start = Math.max(day.from, end - hours * 3600000);
      return { start, end, live, key: (this._dayPick || 'today ' + isoDay(day.from)) + '|' + hours };
    }

    async _loadRoute(trackerId, again) {
      const rm = this._rm;
      const h = this._hass;
      if (!rm || !h) return;
      const w = this._routeWindow();
      if (!w) {
        if (!this._route || this._route.key !== 'off') {
          this._forgetRoute();
          this._route = { key: 'off', at: Date.now(), data: null };
          rm.setRoute([], this._eff().colour, false);
          rm.showNote('');
        }
        return;
      }
      const same = this._route && this._route.key === w.key;
      // This very window is already on its way.
      if (this._routeBusy === w.key) return;
      if (!again && same && (!w.live || Date.now() - this._route.at < ROUTE_REFRESH_MS)) {
        // Back to what is drawn: an answer on its way for another choice is not wanted now.
        if (this._routeBusy) { this._routeBusy = null; this._routeSeq = (this._routeSeq || 0) + 1; }
        return;
      }
      const seq = (this._routeSeq || 0) + 1;
      this._routeSeq = seq;
      this._routeBusy = w.key;
      if (!same) rm.showNote('Loading the route…');
      let data = null;
      try {
        data = await h.callWS({ type: 'fleeta/route', entity_id: trackerId, start_time: new Date(w.start).toISOString(), end_time: new Date(w.end).toISOString() });
      } catch (e) {
        data = null;
      }
      // Only the answer for the latest choice is drawn.
      if (this._routeSeq !== seq || this._rm !== rm) return;
      this._routeBusy = null;
      this._route = { key: w.key, at: Date.now(), data };
      if (data && isFinite(data.days)) this._routeDays = Number(data.days);
      const segs = data && Array.isArray(data.segments) ? data.segments : [];
      rm.setRoute(segs, this._eff().colour, !same);
      rm.showNote(!data ? 'The route is not available just now' : !segs.length ? 'No driving in this time' : '');
      this._paintTrail();
      // Gaps still being matched to roads in the background: ask again shortly (for a few minutes at most).
      clearTimeout(this._pendTimer);
      if (data && data.pending > 0) {
        this._pendTries = same ? (this._pendTries || 0) + 1 : 0;
        if (this._pendTries < 20) {
          this._pendTimer = setTimeout(() => { if (this._rm === rm && this.isConnected) this._loadRoute(trackerId, true); }, PENDING_RETRY_MS);
        }
      } else {
        this._pendTries = 0;
      }
    }

    async _ensureHaMap(trackerId) {
      const c = this._config;
      const box = this._el.map;
      box.classList.toggle('hide', c.show_map === false);
      if (c.show_map === false) return;
      const cfg = this._mapConfig(trackerId, this._trailHours(), 15);
      const key = JSON.stringify(cfg);
      if (key === this._mapCfg) { if (this._map) this._map.hass = this._hass; return; }
      this._mapCfg = key;
      try {
        const helpers = window.loadCardHelpers ? await window.loadCardHelpers() : null;
        if (!helpers) throw new Error('no card helpers');
        if (key !== this._mapCfg) return;
        const el = await helpers.createCardElement(cfg);
        if (key !== this._mapCfg) return;
        el.hass = this._hass;
        box.textContent = '';
        box.appendChild(el);
        this._map = el;
      } catch (e) {
        box.innerHTML = '<div class="none">Map not available</div>';
        this._map = null;
      }
    }

    /* ---------- drawing ---------- */
    _render(force) {
      const h = this._hass;
      if (!h || !this._config) return;
      if (!this._built) this._build();
      const el = this._el;
      const trackerId = this._tracker();
      if (!trackerId) {
        el.head.hidden = true; el.map.hidden = true; el.trail.hidden = true; el.tiles.hidden = true; el.links.hidden = true;
        el.msg.hidden = false;
        el.msg.textContent = 'No FLEETA car found. Add the FLEETA integration, then pick your car in this card\'s settings.';
        return;
      }
      el.head.hidden = false; el.map.hidden = false; el.trail.hidden = false; el.tiles.hidden = false; el.links.hidden = false; el.msg.hidden = true;
      const ids = this._related(trackerId);
      ids.tracker = trackerId;
      // The FLEETA account's own entities: road guessing switch, API calls, update interval.
      if (force || !this._acctIds || !this._acctIds.guess) this._acctIds = this._account();
      Object.assign(ids, this._acctIds);
      this._ids = ids;

      // only redraw when one of our entities has changed (or the clock ticks)
      const watch = ['tracker', 'status', 'speed', 'gps', 'conn', 'event', 'trip', 'picture'].map((k) => ids[k] && h.states[ids[k]]);
      if (!force && this._last && watch.every((s, i) => s === this._last[i])) { if (this._map) this._map.hass = h; return; }
      this._last = watch;
      this._ensureMap(trackerId);
      this._paintTrail();
      this._loadPrefs();

      const st = (k) => (ids[k] ? h.states[ids[k]] : null);
      const ok = (s) => !!s && !BAD.includes(s.state);
      const tracker = st('tracker');

      // header
      const dev = ids.device;
      const name = clean(this._config.name) || clean(dev && (dev.name_by_user || dev.name)) || clean(tracker.attributes.friendly_name) || 'Car';
      el.name.textContent = name;
      const status = st('status');
      this._statusLine = ok(status) ? this._statusText(status.state) : '';
      this._drawPlace(tracker, ok);
      const conn = st('conn');
      const online = conn ? conn.state === 'on' : (ok(status) && status.state !== 'offline');
      el.pill.classList.toggle('off', !online);
      el.pillIcon.setAttribute('icon', online ? 'mdi:cloud-check-outline' : 'mdi:cloud-off-outline');
      el.pillTxt.textContent = online ? 'Online' : 'Offline';
      el.pill.title = el.pillTxt.textContent;
      el.pill.setAttribute('aria-label', el.pillTxt.textContent);

      // Footage and FLEETA app buttons
      const c = this._config;
      el.links.classList.toggle('hide', !c.show_links);
      el.lname.textContent = name;
      el.places.hidden = false;
      el.carRow.classList.remove('one');

      // tiles
      el.statusVal.textContent = ok(status) ? this._statusText(status.state) : '-';
      el.statusIcon.setAttribute('icon', !ok(status) ? 'mdi:car-info' : status.state === 'driving' ? 'mdi:car-arrow-right' : status.state === 'offline' ? 'mdi:car-off' : 'mdi:car-brake-parking');
      const speed = st('speed');
      el.speedVal.textContent = ok(speed) ? this._numText(speed, 0) : '-';
      // While driving, the speed tile shows which way the car is heading.
      const heading = Number((tracker.attributes || {}).heading);
      const driving = ok(status) && status.state === 'driving' && tracker.attributes.heading != null && isFinite(heading);
      el.speedIcon.setAttribute('icon', driving ? 'mdi:navigation' : 'mdi:speedometer');
      el.speedIcon.classList.toggle('dir', driving);
      el.speedIcon.style.transform = driving ? 'rotate(' + Math.round(heading) + 'deg)' : '';
      el.speedLbl.textContent = driving ? 'Speed · ' + compass(heading) : 'Speed';

      const gps = st('gps');
      el.gpsVal.textContent = ok(gps) ? (ago(gps.state) || '-') : '-';

      const trip = st('trip');
      el.trip.hidden = !ids.trip;
      el.tripVal.textContent = ok(trip) ? this._numText(trip, 1) : '-';
      const tripTime = ok(trip) ? mins(trip.attributes.duration_minutes) : '';
      // the time part keeps together when the label goes onto two lines
      el.tripLbl.textContent = 'Last trip' + (tripTime ? ' · ' + nbsp(tripTime) : '');

      this._drawEvent(st('event'), st('picture'), ok);
      // long names (e.g. "Harsh acceleration") drop a size and may use two lines
      this._fit();
    }

    // The latest event's picture, only when it belongs to that event.
    _picture() {
      const h = this._hass;
      const ids = this._ids || {};
      const ev = ids.event && h.states[ids.event];
      const pic = ids.picture && h.states[ids.picture];
      const ok = (s) => !!s && !BAD.includes(s.state);
      const evId = ok(ev) ? ev.attributes.event_id : null;
      const pa = (pic && pic.attributes) || {};
      const src = typeof pa.entity_picture === 'string' && pa.entity_picture.startsWith('/api/image_proxy/') ? pa.entity_picture : '';
      return !!src && ok(pic) && (!evId || pa.event_id === evId) ? src : '';
    }

    _drawEvent(ev, pic, ok) {
      const el = this._el;
      const src = this._picture();
      const pa = (pic && pic.attributes) || {};
      el.event.classList.toggle('has-pic', !!src);
      el.eventIcon.style.display = src ? 'none' : '';
      if (src && el.eventImg.getAttribute('src') !== src) el.eventImg.setAttribute('src', src);
      if (!src && el.eventImg.hasAttribute('src')) el.eventImg.removeAttribute('src');

      if (ok(ev) && ev.attributes.event_type) {
        el.eventVal.textContent = this._eventText(ev.attributes.event_type);
        el.eventLbl.textContent = 'Last event · ' + nbsp(ago(ev.state));
      } else if (src && pa.event_type) {
        el.eventVal.textContent = this._eventText(pa.event_type);
        el.eventLbl.textContent = 'Last event' + (pa.occurred_at ? ' · ' + nbsp(ago(pa.occurred_at)) : '');
      } else {
        el.eventVal.textContent = 'None yet';
        el.eventLbl.textContent = 'Last event';
      }
    }

    _paintSub() {
      const parts = [this._statusLine, this._placeLine].filter((x) => x);
      this._el.place.textContent = parts.join(' · ');
    }

    _drawPlace(tracker, ok) {
      this._placeLine = this._placeText(tracker, ok);
      this._paintSub();
    }

    _placeText(tracker, ok) {
      if (!ok(tracker)) return 'Position unknown';
      const a = tracker.attributes || {};
      const zoneText = this._zoneText(tracker.state);
      // In a zone (Home, Work...) the zone name always wins.
      if (this._config.place !== 'address' || tracker.state !== 'not_home' || !isFinite(a.latitude) || !isFinite(a.longitude)) return zoneText;
      const lat = Number(a.latitude), lon = Number(a.longitude);
      const key = lat.toFixed(3) + ',' + lon.toFixed(3);
      const known = geoMem.get(key) || geoRead()[key];
      if (known) return known;
      if (this._looking !== key) {
        this._looking = key;
        lookupPlace(lat, lon).then((text) => {
          if (this._looking === key) this._looking = null;
          const cur = this._hass && this._ids && this._hass.states[this._ids.tracker];
          const ca = (cur && cur.attributes) || {};
          if (text && isFinite(ca.latitude) && Number(ca.latitude).toFixed(3) + ',' + Number(ca.longitude).toFixed(3) === key) {
            this._placeLine = text;
            this._paintSub();
          }
        });
      }
      return this._placeLine && this._placeLine !== 'Position unknown' ? this._placeLine : zoneText;
    }

    /* ======================================================================
     * Detail screens
     * ==================================================================== */

    // History from Home Assistant's recorder, kept for a minute so reopening a screen is instant.
    async _history(entityIds, startMs, endMs, withAttrs) {
      const h = this._hass;
      const ids = entityIds.filter((x) => x);
      if (!ids.length || !h || !h.callWS) return {};
      const key = ids.join(',') + '|' + Math.floor(startMs / 60000) + '|' + (endMs ? Math.floor(endMs / 60000) : 'now') + '|' + (withAttrs ? 1 : 0);
      const hit = this._hist[key];
      if (hit && Date.now() - hit.at < 60000) return hit.data;
      const msg = {
        type: 'history/history_during_period',
        start_time: new Date(startMs).toISOString(),
        entity_ids: ids,
        minimal_response: !withAttrs,
        no_attributes: !withAttrs,
        significant_changes_only: false,
      };
      if (endMs) msg.end_time = new Date(endMs).toISOString();
      const raw = (await h.callWS(msg)) || {};
      const data = {};
      ids.forEach((id) => {
        data[id] = (raw[id] || []).map((x) => ({
          s: x.s != null ? x.s : x.state,
          a: x.a || x.attributes || {},
          // t: when the state last changed. u: when this reading arrived (a new position keeps the same state).
          t: (x.lc != null ? x.lc : x.lu != null ? x.lu : Date.parse(x.last_changed) / 1000) * 1000,
          u: (x.lu != null ? x.lu : Date.parse(x.last_updated || x.last_changed) / 1000) * 1000,
        })).filter((r) => isFinite(r.t)).sort((a, b) => a.u - b.u || a.t - b.t);
      });
      this._hist[key] = { at: Date.now(), data };
      const keys = Object.keys(this._hist);
      if (keys.length > 30) delete this._hist[keys[0]];
      return data;
    }

    // Rows of states into [{s, from, to}] stretches. Short gaps while Home Assistant restarts are joined up.
    _stretches(rows, start, end) {
      const out = [];
      rows.forEach((r) => {
        const t = Math.max(r.t, start);
        const last = out[out.length - 1];
        if (last && last.s === r.s) return;
        if (last) last.to = t;
        out.push({ s: r.s, from: t, to: end });
      });
      const kept = out.filter((x, i) => !(BAD.includes(x.s) && x.to - x.from < 20 * 60000 && i > 0 && i < out.length - 1));
      const joined = [];
      kept.forEach((x) => {
        const last = joined[joined.length - 1];
        if (last && last.s === x.s) last.to = x.to;
        else joined.push(Object.assign({}, x));
      });
      joined.forEach((x, i) => { if (joined[i + 1]) x.to = joined[i + 1].from; });
      return joined;
    }

    _stateAt(stretches, t) {
      const s = stretches.find((x) => x.from <= t && t < x.to);
      return s ? s.s : null;
    }

    _openSheet(kind, from) {
      if (!this._hass || !this._ids) return;
      this._closeSheet(true);
      const host = document.createElement('div');
      host.setAttribute('data-fleeta-sheet', kind);
      const root = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = SHEET_CSS;
      const wrap = mk('div', 'wrap');
      const scrim = mk('div', 'scrim');
      const sheet = mk('div', 'sheet' + (kind === 'event' ? ' dark' : ''));
      sheet.setAttribute('role', 'dialog');
      sheet.setAttribute('aria-modal', 'true');
      const top = mk('div', 'top');
      const grab = mk('div', 'grab');
      const sh = mk('div', 'sh');
      const bdg = add(mk('div', 'bdg'), mkIcon('mdi:car'));
      const st = mk('div', 'st');
      const tTitle = mk('div', 't');
      const tValue = mk('div', 'v');
      add(st, tTitle, tValue);
      const x = mk('button', 'x');
      x.type = 'button';
      x.setAttribute('aria-label', 'Close');
      add(x, mkIcon('mdi:close'));
      add(sh, bdg, st, x);
      add(top, grab, sh);
      const body = mk('div', 'body');
      add(sheet, top, body);
      add(wrap, scrim, sheet);
      root.append(style, wrap);
      document.body.appendChild(host);

      const s = { kind, host, wrap, sheet, body, bdg, tTitle, tValue, from, data: {}, sig: null, mapEl: null, range: 'trip', day: 0, token: 0 };
      this._sheet = s;
      const close = () => this._closeSheet(false);
      x.addEventListener('click', close);
      scrim.addEventListener('click', close);
      // The page behind stays still while a screen is open.
      [scrim, top].forEach((n) => {
        n.addEventListener('wheel', (e) => e.preventDefault(), { passive: false });
        n.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
      });
      s.onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
      document.addEventListener('keydown', s.onKey);
      this._dragToClose(s, top);

      this._fillSheet(true);
      requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.add('open')));
      // Keyboard users land on the close button; on touch screens nothing is highlighted.
      const touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      if (!touch) setTimeout(() => { try { x.focus({ preventScroll: true }); } catch (e) { /* old browser */ } }, 60);
      this._loadSheet(s);
    }

    // Swipe down on the top of a screen to close it. Scrolling the content never closes it.
    _dragToClose(s, top) {
      let startY = null, dy = 0, id = null;
      top.addEventListener('pointerdown', (e) => {
        if (e.target.closest && e.target.closest('.x')) return;
        if (window.matchMedia && window.matchMedia('(min-width:700px)').matches) return;
        startY = e.clientY; dy = 0; id = e.pointerId;
        try { top.setPointerCapture(id); } catch (err) { /* ignore */ }
        s.sheet.classList.add('dragging');
      });
      top.addEventListener('pointermove', (e) => {
        if (startY == null || e.pointerId !== id) return;
        dy = Math.max(0, e.clientY - startY);
        s.sheet.style.transform = 'translateY(' + dy + 'px)';
      });
      const end = (e) => {
        if (startY == null || (e && e.pointerId !== id)) return;
        startY = null;
        s.sheet.classList.remove('dragging');
        s.sheet.style.transform = '';
        if (dy > 90) this._closeSheet(false);
      };
      top.addEventListener('pointerup', end);
      top.addEventListener('pointercancel', end);
    }

    _closeSheet(now) {
      const s = this._sheet;
      if (!s) return;
      this._sheet = null;
      document.removeEventListener('keydown', s.onKey);
      this._stopVideo(s);
      const gone = () => {
        if (s.host.parentNode) s.host.parentNode.removeChild(s.host);
        if (s.routeMap) { s.routeMap.destroy(); s.routeMap = null; }
      };
      if (now) gone();
      else {
        s.wrap.classList.remove('open');
        setTimeout(gone, 300);
        if (s.from && s.from.isConnected) { try { s.from.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
      }
    }

    // Fetch what the open screen needs from history, then draw it again.
    async _loadSheet(s) {
      const ids = this._ids;
      const now = Date.now();
      const week = now - 7 * 86400000;
      const today = dayStart(now);
      const h = this._hass;
      const sel = this._tripNow(s);
      const tStart = sel.start;
      const tEnd = sel.end || now;
      const jobs = [];
      // A screen can ask again (another day picked); only the latest answer is kept.
      const token = s.token;
      const want = (name, p) => jobs.push(p.then((d) => { if (s.token === token) s.data[name] = d; })
        .catch(() => { if (s.token === token) s.data[name] = null; }));
      if (s.kind === 'status') {
        want('status', this._history([ids.status], week, null, false));
        // Positions (with their attributes) and speed, to work out today's stops.
        want('track', this._history([ids.tracker], today - STOP_LEAD_MS, null, true));
        want('speedDay', this._history([ids.speed], today - STOP_LEAD_MS, null, false));
      } else if (s.kind === 'places') {
        const { from, to } = this._dayRange(s.day);
        const end = Math.min(to + STOP_LEAD_MS, now);
        const until = end >= now - 60000 ? null : end;
        want('track', this._history([ids.tracker], from - STOP_LEAD_MS, until, true));
        want('speedDay', this._history([ids.speed], from - STOP_LEAD_MS, until, false));
        want('statusDay', this._history([ids.status], from - STOP_LEAD_MS, until, false));
      } else if (s.kind === 'speed') {
        if (isFinite(tStart)) {
          want('speedTrip', this._history([ids.speed], tStart - 120000, tEnd + 120000, false));
          want('tripStatus', this._history([ids.status], tStart - 60000, tEnd + 60000, false));
        }
        want('speed6h', this._history([ids.speed], now - 6 * 3600000, null, false));
        want('trips', this._history([ids.trip], week, null, true));
        want('events', this._history([ids.event], week, null, true));
      } else if (s.kind === 'trip') {
        want('trips', this._history([ids.trip], week, null, true));
        if (isFinite(tStart)) {
          want('speedTrip', this._history([ids.speed], tStart - 120000, tEnd + 120000, false));
          want('tripStatus', this._history([ids.status], tStart - 60000, tEnd + 60000, false));
          want('tripPlace', this._history([ids.tracker], tStart - 1800000, tEnd + 600000, false));
        }
      } else if (s.kind === 'event') {
        want('events', this._history([ids.event], week, null, true));
        // Where the car was when the event happened, if FLEETA sent no position with it.
        const ev = ids.event && h.states[ids.event];
        const ea = (ev && ev.attributes) || {};
        const et = Date.parse(ea.occurred_at) || Date.parse(ev && ev.state);
        if (ea.latitude == null && isFinite(et)) want('evPlace', this._history([ids.tracker], et - 1800000, Math.min(now, et + 300000), false));
      }
      await Promise.all(jobs);
      if (this._sheet === s && s.token === token) { s.loaded = true; this._fillSheet(true); }
    }

    // Local midnight to midnight, `back` days ago (0 = today). Follows clock changes.
    _dayRange(back) {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - (Number(back) || 0));
      const n = new Date(d);
      n.setDate(n.getDate() + 1);
      return { from: d.getTime(), to: n.getTime() };
    }

    // Keep an open screen up to date when the car's entities change.
    _sheetHass() {
      const s = this._sheet;
      if (!s || !this._ids) return;
      if (s.mapEl) s.mapEl.hass = this._hass;
      this._fillSheet(false);
    }

    _fillSheet(force) {
      const s = this._sheet;
      const h = this._hass;
      if (!s || !h || !this._ids) return;
      const ids = this._ids;
      // Each screen only redraws when something it shows has changed (a redraw would undo a zoom).
      const WATCH = {
        status: ['tracker', 'status', 'conn', 'gps', 'trip'],
        speed: ['speed', 'status', 'tracker', 'trip'],
        trip: ['trip', 'speed'],
        event: ['event', 'picture', 'speed'],
        places: ['tracker', 'status', 'speed'],
        settings: ['guess'],
      };
      const sig = WATCH[s.kind].map((k) => ids[k] && h.states[ids[k]]);
      if (!force && s.sig && sig.every((x, i) => x === s.sig[i])) return;
      // A clip on show is not interrupted by the car's readings changing.
      if (!force && s.vid && s.vid.state === 'ready') return;
      s.sig = sig;
      const name = this._el && this._el.name ? this._el.name.textContent : '';
      const keep = s.body.scrollTop;
      const frag = document.createDocumentFragment();
      if (s.kind === 'status') this._sheetStatus(s, frag, name);
      else if (s.kind === 'speed') this._sheetSpeed(s, frag, name);
      else if (s.kind === 'trip') this._sheetTrip(s, frag, name);
      else if (s.kind === 'places') this._sheetPlaces(s, frag, name);
      else if (s.kind === 'settings') this._sheetSettings(s, frag);
      else this._sheetEvent(s, frag);
      s.body.textContent = '';
      s.body.appendChild(frag);
      s.body.scrollTop = keep;
      // Moving a playing clip pauses it: carry on from the same place.
      if (s.vid && s.vid.resume && s.vid.el) {
        s.vid.resume = false;
        const p = s.vid.el.play();
        if (p && p.catch) p.catch(() => {});
      }
    }

    /* ---------- pieces used on the screens ---------- */
    _head(s, icon, title, value) {
      s.bdg.textContent = '';
      add(s.bdg, mkIcon(icon));
      s.tTitle.textContent = title;
      s.tValue.textContent = value;
      s.sheet.setAttribute('aria-label', title + ' - ' + value);
    }
    _hero(big, unit) { return add(mk('div', 'hero'), mk('span', 'big', big), unit ? mk('span', 'u', unit) : null); }
    _panel(title, right) {
      const p = mk('div', 'panel');
      const ph = add(mk('div', 'ph'), mk('span', '', title));
      if (right) ph.appendChild(typeof right === 'string' ? mk('span', '', right) : right);
      p.appendChild(ph);
      return p;
    }
    _kv(pairs) {
      const g = mk('div', 'kv');
      pairs.filter((p) => p).forEach(([l, v]) => add(g, add(mk('div', 'k'), mk('div', 'l', l), mk('div', 'v', v == null || v === '' ? '-' : v))));
      return g;
    }
    _item(icon, title, small, right) {
      return add(mk('div', 'it'), mkIcon(icon), add(mk('div', 'a'), document.createTextNode(title), small ? mk('small', '', small) : null), mk('div', 'b', right || ''));
    }
    _acts(list) {
      const row = mk('div', 'acts');
      list.filter((a) => a).forEach((a) => {
        const b = mk('button', 'act' + (a.primary ? ' pri' : ''));
        b.type = 'button';
        add(b, mkIcon(a.icon), document.createTextNode(a.label));
        b.addEventListener('click', a.run);
        row.appendChild(b);
      });
      return row;
    }
    _loading() { return mk('div', 'muted', 'Loading…'); }

    /* ---------- Status ---------- */
    _sheetStatus(s, frag, name) {
      const h = this._hass;
      const ids = this._ids;
      const status = ids.status && h.states[ids.status];
      const tracker = h.states[ids.tracker];
      const conn = ids.conn && h.states[ids.conn];
      const gps = ids.gps && h.states[ids.gps];
      const cur = status && !BAD.includes(status.state) ? status.state : null;
      this._head(s, cur === 'driving' ? 'mdi:car-arrow-right' : cur === 'offline' ? 'mdi:car-off' : 'mdi:car-brake-parking', 'Status', name);
      frag.appendChild(this._hero(cur ? this._statusText(cur) : 'Unknown'));

      const now = Date.now();
      const today = dayStart(now);
      const rows = s.data.status && s.data.status[ids.status];
      const stretches = rows ? this._stretches(rows, now - 7 * 86400000, now) : null;
      // When the current status started.
      let since = null;
      if (stretches && stretches.length && cur && stretches[stretches.length - 1].s === cur) since = stretches[stretches.length - 1].from;
      const trip = ids.trip && h.states[ids.trip];
      if (since == null && cur !== 'driving' && trip && Date.parse(trip.attributes.ended_at)) since = Date.parse(trip.attributes.ended_at);
      const placeName = tracker && !BAD.includes(tracker.state) ? this._placeText(tracker, (x) => !!x && !BAD.includes(x.state)) : '';
      const away = tracker && tracker.state === 'not_home';
      let subText = cur === 'driving' ? 'On the road'
        : placeName ? (away && placeName === this._zoneText('not_home') ? placeName : 'At ' + placeName) : '';
      if (since != null && stretches && since <= now - 7 * 86400000 + 60000) subText += (subText ? ' · ' : '') + 'for more than 7 days';
      else if (since != null) subText += (subText ? ' since ' : 'Since ') + (dayStart(since) === today ? clock(h, new Date(since)) : when(h, since)) + ' · ' + span(now - since);
      if (subText) frag.appendChild(mk('div', 'sub', subText));

      // Today, as a bar of parked and driving.
      const tod = stretches ? stretches.filter((x) => x.to > today).map((x) => ({ s: x.s, from: Math.max(x.from, today), to: x.to })) : null;
      const driven = tod ? tod.filter((x) => x.s === 'driving').reduce((a, x) => a + (x.to - x.from), 0) : 0;
      const p = this._panel('Today', tod ? 'Driving ' + (driven ? span(driven) : 'none') : '');
      if (!tod) p.appendChild(s.loaded ? mk('div', 'muted', 'No history for today.') : this._loading());
      else {
        const bar = mk('div', 'tl');
        const total = now - today;
        if (tod.length && tod[0].from > today) {
          const gap = mk('span', 's-none');
          gap.style.width = ((tod[0].from - today) / total * 100) + '%';
          bar.appendChild(gap);
        }
        tod.forEach((x) => {
          const n = mk('span', 's-' + (x.s === 'driving' || x.s === 'parked' || x.s === 'offline' ? x.s : 'none'));
          n.style.width = Math.max(0.4, (x.to - x.from) / total * 100) + '%';
          n.title = this._statusText(x.s) + ' ' + clock(h, new Date(x.from)) + ' – ' + clock(h, new Date(x.to));
          bar.appendChild(n);
        });
        // Hour marks placed at their true position along the day so far.
        const axis = mk('div', 'axis abs');
        [0, 6, 12, 18].forEach((hr) => {
          const at = hr * 3600000 / total;
          if (at > 0.86) return;
          const lab = mk('span', '', clock(h, new Date(today + hr * 3600000)));
          lab.style.left = (at * 100) + '%';
          if (hr > 0) lab.style.transform = 'translateX(-50%)';
          axis.appendChild(lab);
        });
        const nowLab = mk('span', '', 'Now');
        nowLab.style.right = '0';
        axis.appendChild(nowLab);
        const leg = mk('div', 'leg');
        [['Parked', '#3a4e86'], ['Driving', '#35c47c'], ['Offline', '#5d6378']].forEach(([t, c]) => {
          const i = mk('i'); i.style.background = c;
          add(leg, add(mk('span'), i, document.createTextNode(t)));
        });
        add(p, bar, axis, leg);
      }
      frag.appendChild(p);

      // Today's stops, newest first. "7 days" opens the Places stopped screen.
      const more = mk('button', 'lnk');
      more.type = 'button';
      add(more, document.createTextNode('7 days'), mkIcon('mdi:chevron-right'));
      more.setAttribute('aria-label', 'Places stopped, last 7 days');
      more.addEventListener('click', () => this._openSheet('places', s.from));
      const sp = this._panel("Today's stops", more);
      const track = s.data.track && s.data.track[ids.tracker];
      const stops = track ? this._stops(track, s.data.speedDay && s.data.speedDay[ids.speed], rows, today - STOP_LEAD_MS, now) : null;
      if (!stops) sp.appendChild(s.loaded ? mk('div', 'muted', 'No stops recorded today.') : this._loading());
      else {
        const list = stops.filter((x) => x.to > today).reverse();
        const day = this._dayRange(0);
        list.slice(0, 12).forEach((x) => sp.appendChild(this._stopItem(x, day.from, day.to, now)));
        if (!list.length) sp.appendChild(mk('div', 'muted', 'No stops yet today.'));
      }
      frag.appendChild(sp);

      const online = conn ? conn.state === 'on' : cur && cur !== 'offline';
      frag.appendChild(this._kv([
        ['Dashcam', online ? 'Online' : 'Offline'],
        ['Last GPS fix', gps && !BAD.includes(gps.state) ? when(h, Date.parse(gps.state)) : '-'],
      ]));
      frag.appendChild(this._acts([
        { icon: 'mdi:map-search-outline', label: 'Show on map', primary: true, run: () => this._sheetMoreInfo(ids.tracker) },
        ids.status ? { icon: 'mdi:history', label: 'History', run: () => this._sheetMoreInfo(ids.status) } : null,
      ]));
    }

    /* ---------- Places stopped ---------- */
    // Where the car stopped between start and end, oldest first, worked out from Home Assistant's history:
    // the device tracker's positions (rows with attributes), the speed and the status.
    // FLEETA sends a reading every few minutes, so a stop is a run of readings in one place (within STOP_MOVE_M)
    // where the car was seen still: under STOP_SLOW_KMH, Parked, or with the camera offline for a long time.
    // One still reading can be a moment at traffic lights, so a stop must also last longer than one reading,
    // unless it is in a small zone such as a shop or a school.
    _stops(track, speedRows, statusRows, start, end) {
      const h = this._hass;
      const now = Date.now();
      const sp = this._ids && this._ids.speed && h.states[this._ids.speed];
      const toKmh = TO_KMH[(sp && sp.attributes && sp.attributes.unit_of_measurement) || 'km/h'] || 1;
      const pts = [];
      (track || []).forEach((r) => {
        const a = r.a || {};
        const t = r.u != null && isFinite(r.u) ? r.u : r.t;
        if (a.latitude == null || a.longitude == null || BAD.includes(r.s)) return;
        const lat = Number(a.latitude), lon = Number(a.longitude);
        if (!isFinite(t) || !isFinite(lat) || !isFinite(lon) || t > end) return;
        pts.push({ t: Math.max(t, start), s: r.s, lat, lon, fs: a.fleeta_status });
      });
      pts.sort((a, b) => a.t - b.t);

      // Runs of readings in one place.
      const segs = [];
      pts.forEach((p) => {
        const cur = segs[segs.length - 1];
        if (cur && metres(cur.lat, cur.lon, p.lat, p.lon) <= STOP_MOVE_M) { cur.pts.push(p); return; }
        if (cur) cur.to = p.t;
        segs.push({ from: p.t, to: end, lat: p.lat, lon: p.lon, pts: [p] });
      });

      // True if any reading in force during [a, b) passes the test.
      const during = (rows, a, b, test) => {
        let inForce = null;
        for (const r of rows || []) {
          if (r.t <= a + 10000) { inForce = r; continue; }
          if (r.t >= b) break;
          if (test(r.s)) return true;
        }
        return !!inForce && test(inForce.s);
      };
      const slow = (v) => v != null && !BAD.includes(v) && isFinite(Number(v)) && Number(v) * toKmh < STOP_SLOW_KMH;
      const moving = (v) => v != null && !BAD.includes(v) && isFinite(Number(v)) && !slow(v);
      const valueAt = (rows, t) => {
        let v = null;
        for (const r of rows || []) { if (r.t <= t) v = r.s; else break; }
        return v;
      };
      segs.forEach((g) => {
        // Pulling away: a later reading in the same place that is already moving ends the stop there.
        for (let i = 1; i < g.pts.length; i += 1) {
          if (g.pts[i].fs !== 'parked' && moving(valueAt(speedRows, g.pts[i].t + 10000))) { g.to = g.pts[i].t; break; }
        }
        g.open = g.to >= end && end >= now - 60000;
        g.cut = !g.open && g.to >= end;
        g.early = g.from <= start + 1000;
        g.dur = g.to - g.from;
        g.still = during(speedRows, g.from, g.to, slow) || during(statusRows, g.from, g.to, (v) => v === 'parked')
          || g.pts.some((p) => p.fs === 'parked');
        // Camera offline in one place for a long time: parked with the camera asleep.
        g.asleep = !g.still && (g.open || g.cut || g.dur >= STOP_OFFLINE_MS)
          && (during(statusRows, g.from, g.to, (v) => v === 'offline') || g.pts.some((p) => p.fs === 'offline'));
      });

      // How far apart readings come while driving, so a stop is always longer than one reading.
      const gaps = segs.filter((g) => !g.still && !g.asleep && !g.open && g.dur > 0 && g.dur < 40 * 60000)
        .map((g) => g.dur).sort((a, b) => a - b);
      const minDur = Math.max(STOP_MIN_MS, (gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0) * 1.6);

      const stops = [];
      segs.forEach((g) => {
        if (!g.still && !g.asleep) return;
        const zone = this._zoneHit(g.lat, g.lon);
        const small = !!zone && zone.r <= STOP_SMALL_ZONE_M;
        if (g.dur < minDur && !g.early && !(small && g.still)) return;
        const last = stops[stops.length - 1];
        // The same place again straight after (moving about a big car park): one stop.
        const same = last && last.to >= g.from - 120000 && (zone && last.zone ? zone.id === last.zone.id
          : !zone && !last.zone && metres(last.lat, last.lon, g.lat, g.lon) <= 300);
        if (same) { last.to = g.to; last.open = g.open; last.cut = g.cut; return; }
        stops.push({ from: g.from, to: g.to, open: g.open, cut: g.cut, early: g.early, lat: g.lat, lon: g.lon, state: g.pts[0].s, zone });
      });
      return stops;
    }

    // A stop's name and icon: your zone (as it is now, so a newly named place shows its name),
    // else the zone it was in at the time, else the street when that setting is on and already looked up.
    _stopPlace(st) {
      if (st.zone) {
        const home = st.zone.id === 'zone.home';
        return { name: st.zone.name, icon: home ? 'mdi:home' : 'mdi:map-marker', cls: home ? 'home' : '' };
      }
      if (st.state && st.state !== 'not_home') {
        const home = st.state === 'home';
        return { name: this._zoneText(st.state), icon: home ? 'mdi:home' : 'mdi:map-marker', cls: home ? 'home' : '' };
      }
      if (this._config.place === 'address') {
        const key = st.lat.toFixed(3) + ',' + st.lon.toFixed(3);
        const known = geoMem.get(key) || geoRead()[key];
        if (known) return { name: clean(known), icon: 'mdi:map-marker', cls: '' };
      }
      return { name: 'Unnamed stop', icon: 'mdi:map-marker-question-outline', cls: 'unnamed' };
    }

    // One stop as a line: place, when, how long. Tapping it opens the place in Google Maps.
    _stopItem(st, dFrom, dTo, now) {
      const h = this._hass;
      const place = this._stopPlace(st);
      const at = (t) => (t >= dFrom && t < dTo ? clock(h, new Date(t)) : when(h, t));
      let small, right = '';
      if (st.early) small = st.open ? 'All day so far' : st.to < dTo ? 'Until ' + at(st.to) : 'All day';
      else if (st.open) { small = 'Since ' + at(st.from); right = span(now - st.from); }
      else if (st.cut) small = 'From ' + at(st.from);
      else { small = at(st.from) + ' – ' + at(st.to); right = span(st.to - st.from); }
      const row = this._item(place.icon, place.name, small, right);
      row.classList.add('tap');
      if (place.cls) row.classList.add(place.cls);
      row.tabIndex = 0;
      row.setAttribute('role', 'link');
      row.setAttribute('aria-label', place.name + ', ' + small + (right ? ', ' + right : '') + '. Opens Google Maps.');
      row.title = 'Open in Google Maps';
      row.appendChild(mkIcon('mdi:open-in-new', 'gi'));
      const go = () => openUrl(mapLink(st.lat, st.lon));
      row.addEventListener('click', go);
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      return row;
    }

    _sheetPlaces(s, frag, name) {
      const h = this._hass;
      const ids = this._ids;
      const c = this._config;
      const now = Date.now();
      this._head(s, 'mdi:map-marker-multiple', 'Places stopped', name);
      const day = this._dayRange(s.day);
      const track = s.data.track && s.data.track[ids.tracker];
      const stops = track && track.length
        ? this._stops(track, s.data.speedDay && s.data.speedDay[ids.speed], s.data.statusDay && s.data.statusDay[ids.status],
          day.from - STOP_LEAD_MS, Math.min(day.to + STOP_LEAD_MS, now))
        : null;
      const list = stops ? stops.filter((x) => x.to > day.from && x.from < day.to) : null;
      const n = list ? list.length : null;
      frag.appendChild(this._hero(n == null ? (s.loaded ? '0' : '…') : String(n), n === 1 ? 'stop' : 'stops'));
      let dateText;
      try { dateText = new Intl.DateTimeFormat(lang(h), { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(day.from)); } catch (e) { dateText = new Date(day.from).toDateString(); }
      frag.appendChild(mk('div', 'sub', (s.day === 0 ? 'Today, ' : s.day === 1 ? 'Yesterday, ' : '') + dateText));

      // The last 7 days.
      const days = mk('div', 'days');
      days.setAttribute('role', 'group');
      days.setAttribute('aria-label', 'Day');
      for (let k = 0; k < 7; k += 1) {
        const b = mk('button', k === s.day ? 'on' : '', dayName(h, new Date(this._dayRange(k).from)));
        b.type = 'button';
        b.setAttribute('aria-pressed', k === s.day ? 'true' : 'false');
        b.addEventListener('click', () => {
          if (s.day === k) return;
          s.day = k;
          s.token += 1;
          s.data = {};
          s.loaded = false;
          this._fillSheet(true);
          this._loadSheet(s);
        });
        days.appendChild(b);
      }
      frag.appendChild(days);

      const p = this._panel('Stops', list && list.length ? 'Newest first' : '');
      if (!list) p.appendChild(s.loaded ? mk('div', 'muted', 'No history for this day.') : this._loading());
      else if (!list.length) p.appendChild(mk('div', 'muted', 'No stops this day.'));
      else list.slice().reverse().forEach((x) => p.appendChild(this._stopItem(x, day.from, day.to, now)));
      frag.appendChild(p);
      frag.appendChild(mk('div', 'note', 'Worked out from Home Assistant\'s history of where the car was and how fast it was going. '
        + 'FLEETA sends these every few minutes, so a stop of only a minute or two may not show. Tap a place to open it in Google Maps.'));
      frag.appendChild(this._acts([
        { icon: 'mdi:history', label: 'History', run: () => this._sheetMoreInfo(ids.tracker) },
        c.places_path ? { icon: 'mdi:view-dashboard-outline', label: 'Your stops page', run: () => { this._closeSheet(true); this._navigate(c.places_path); } } : null,
      ]));
    }

    /* ---------- The trip's route on a screen ---------- */
    async _sheetRouteMap(s, from, to) {
      const holder = s.mapEl;
      let lib = null;
      try { lib = await loadMapLib(); } catch (e) { lib = null; }
      if (this._sheet !== s) return;
      if (!lib) { this._sheetHaMap(s, holder, from); return; }
      const host = mk('div');
      if (holder.parentNode) holder.parentNode.replaceChild(host, holder);
      s.mapEl = host;
      let rm = null;
      try {
        rm = new RouteMap(lib.L, host, lib.css, {});
        s.routeMap = rm;
        const eff = this._eff();
        rm.setLook(eff.look, !!(this._hass.themes && this._hass.themes.darkMode), await tileSource(this._hass));
        rm.setZones(this._zoneList());
        rm.showNote('Loading the route…');
        const end = Math.min(to + 60000, from + 25 * 3600000, Date.now());
        const ask = { type: 'fleeta/route', entity_id: this._ids.tracker, start_time: new Date(from - 60000).toISOString(), end_time: new Date(end).toISOString() };
        let data = await this._hass.callWS(ask);
        if (this._sheet !== s || s.routeMap !== rm) return;
        let segs = data && Array.isArray(data.segments) ? data.segments : [];
        rm.setRoute(segs, eff.colour, true);
        rm.showNote(segs.length ? '' : 'No route for this trip');
        // Gaps still being matched to roads: ask again while the screen is open.
        for (let tries = 0; data && data.pending > 0 && tries < 15; tries += 1) {
          await new Promise((r) => setTimeout(r, PENDING_RETRY_MS));
          if (this._sheet !== s || s.routeMap !== rm) return;
          data = await this._hass.callWS(ask);
          if (this._sheet !== s || s.routeMap !== rm) return;
          segs = data && Array.isArray(data.segments) ? data.segments : segs;
          rm.setRoute(segs, eff.colour, false);
        }
      } catch (e) {
        if (rm && s.routeMap === rm) rm.showNote('The route is not available just now');
        else if (!rm) this._sheetHaMap(s, host, from);
      }
    }
    // Home Assistant's own map card, if the card's own map cannot load.
    async _sheetHaMap(s, holder, from) {
      try {
        const hours = Math.max(1, Math.min(168, Math.ceil((Date.now() - from) / 3600000)));
        const helpers = window.loadCardHelpers ? await window.loadCardHelpers() : null;
        if (!helpers) throw new Error('no card helpers');
        const el = await helpers.createCardElement(this._mapConfig(this._ids.tracker, hours, 14));
        el.hass = this._hass;
        if (this._sheet !== s) return;
        s.mapEl = el;
        if (holder.parentNode) holder.parentNode.replaceChild(el, holder);
      } catch (e) {
        holder.textContent = 'Map not available';
      }
    }

    /* ---------- FLEETA settings ---------- */
    _sheetSettings(s, frag) {
      const h = this._hass;
      const ids = this._ids;
      const eff = this._eff();
      s.info = s.info || new Set();
      const who = h.user && h.user.name ? clean(h.user.name) : '';
      this._head(s, 'mdi:cog-outline', 'FLEETA settings', who ? 'Saved for ' + who : 'Saved for you');
      const save = (patch) => this._savePrefs(Object.assign({}, this._prefs || {}, patch));
      const row = (key, label, control, info) => {
        const r = mk('div', 'srow');
        const top = add(mk('div', 'stop'), mk('div', 'slab', label), control);
        const ib = mk('button', 'ib');
        ib.type = 'button';
        ib.title = 'What this means';
        ib.setAttribute('aria-label', 'About ' + label);
        add(ib, mkIcon('mdi:information-outline'));
        const txt = mk('div', 'sinfo', info);
        const paint = () => { txt.hidden = !s.info.has(key); ib.setAttribute('aria-expanded', s.info.has(key) ? 'true' : 'false'); ib.classList.toggle('on', s.info.has(key)); };
        ib.addEventListener('click', () => { if (s.info.has(key)) s.info.delete(key); else s.info.add(key); paint(); });
        paint();
        top.appendChild(ib);
        return add(r, top, txt);
      };
      const select = (label, choices, value, onChange) => {
        const sel = mk('select', 'ssel');
        sel.setAttribute('aria-label', label);
        choices.forEach(([v, text]) => { const o = mk('option', '', text); o.value = String(v); sel.appendChild(o); });
        sel.value = String(value);
        sel.addEventListener('change', () => onChange(sel.value));
        return sel;
      };
      const colour = (label, value, onChange) => {
        const inp = mk('input', 'scol');
        inp.type = 'color';
        inp.value = toHex(value);
        inp.setAttribute('aria-label', label);
        inp.addEventListener('change', () => onChange(inp.value));
        return inp;
      };

      const map = this._panel('Map');
      add(map,
        row('look', 'Map colours', select('Map colours', LOOK_CHOICES, eff.look, (v) => save({ look: v })),
          'How the map looks: the OpenStreetMap map in Light, Colourful, Grey or Dark colours. Follow my theme switches between Colourful and Dark '
          + 'with your Home Assistant theme. The map pictures come through your own Home Assistant (2026.11 and newer); on older versions they come '
          + 'straight from OpenStreetMap, which then sees which area is being looked at.'),
        row('colour', 'Route colour', colour('Route colour', eff.colour, (v) => save({ colour: v })),
          'The latest drive is drawn in this colour and earlier ones in paler shades of it, so you can see the order the car went in. '
          + 'Small arrows along the route show which way it was going. Dashed parts are guessed (see Road guessing).'),
        row('hours', 'Hours shown', select('Hours shown', HOUR_CHOICES.map((x) => [x, hourText(x)]), eff.hours, (v) => save({ hours: Number(v) })),
          'How much of the day the route shows when the card opens. The hours list under the map changes it for now, on that device. '
          + 'The route never goes back past midnight: pick a date under the map to look at an earlier day.'));
      frag.appendChild(map);

      const tr = this._panel('Trace');
      add(tr,
        row('moving', 'Moving', colour('Trace colour while moving', eff.trace.moving, (v) => save({ moving: v })),
          'Trace plays the chosen day and hours with a small car, over and over until you tap Trace again. It hurries through stops, '
          + 'so a whole day plays in under a minute. The car is this colour while it is moving.'),
        row('stopped', 'Stopped', colour('Trace colour while stopped', eff.trace.stopped, (v) => save({ stopped: v })),
          'The car\'s colour while it is stopped. Each stop shows for about a second, whatever its length.'),
        row('guess', 'Guessed or unknown', colour('Trace colour where guessed', eff.trace.guess, (v) => save({ guess: v })),
          'The car\'s colour where its position is guessed: the camera was offline or sent no detailed track, so the way between two known points '
          + 'is worked out. These parts are dashed on the map.'));
      frag.appendChild(tr);

      const rg = this._panel('Road guessing');
      const sw = ids.guess && h.states[ids.guess];
      const on = !!sw && sw.state === 'on';
      const tog = mk('button', 'tog' + (on ? ' on' : ''));
      tog.type = 'button';
      tog.setAttribute('role', 'switch');
      tog.setAttribute('aria-checked', on ? 'true' : 'false');
      tog.setAttribute('aria-label', 'Guess roads when offline');
      tog.disabled = !sw;
      tog.addEventListener('click', () => {
        if (!ids.guess) return;
        tog.disabled = true;
        h.callService('switch', on ? 'turn_off' : 'turn_on', { entity_id: ids.guess }).catch(() => { tog.disabled = false; });
      });
      add(rg, row('road', 'Guess roads when offline', tog,
        'On: a gap in the route (the camera was offline, or only the every-few-minutes positions are known) follows the most likely road, '
        + 'worked out by a free OpenStreetMap routing service run by FOSSGIS. Only the two ends of each gap are sent, each gap once, '
        + 'and FOSSGIS keeps a log of the requests. It is the likeliest road, usually the quickest, so now and then it will not be the road actually taken. '
        + 'Off: a gap is a straight dashed line and nothing is sent. This is one setting for the whole of Home Assistant, not just for you.'));
      if (!sw) rg.appendChild(mk('div', 'muted', 'Not available: update the FLEETA integration to 1.6.0 or newer.'));
      frag.appendChild(rg);

      const acc = this._panel('FLEETA account');
      const calls = ids.calls && h.states[ids.calls];
      const ca = (calls && calls.attributes) || {};
      const tier = ca.tier ? words(String(ca.tier)) : '';
      const gps = this._route && this._route.data ? this._route.data.gps_days : null;
      const days = gps != null ? (gps ? gps + ' days' + (tier ? ' (' + tier + ' plan)' : '') : 'None on this plan') : (tier ? tier + ' plan' : 'Not known yet');
      const used = calls && isFinite(Number(calls.state)) ? num(h, Number(calls.state), 0) + (isFinite(Number(ca.monthly_limit)) ? ' of ' + num(h, Number(ca.monthly_limit), 0) : '') : '-';
      const iv = ids.interval && h.states[ids.interval];
      const every = iv && isFinite(Number(iv.state)) ? 'Every ' + num(h, Number(iv.state), 1) + ' min' : '-';
      add(acc,
        row('gpsdays', 'GPS history kept', mk('div', 'sval', days),
          'FLEETA keeps the dashcam\'s detailed GPS track for 30 days on Standard, 90 on Pro and 120 on Enterprise. '
          + 'For older days, or plans without it, the route uses the positions Home Assistant saved (usually the last 10 days).'),
        row('calls', 'API calls this month', mk('div', 'sval', used),
          'FLEETA allows a set number of calls a month. The integration paces itself so it never runs out: more often while driving, less while parked. '
          + 'A finished trip\'s track is read once and remembered, so looking back at the route costs very few calls.'),
        row('interval', 'Checks FLEETA', mk('div', 'sval', every),
          'How often the integration asks FLEETA where the car is, worked out from the calls left this month. You can only slow it down, '
          + 'in Settings › Devices & services › FLEETA (BlackVue) › Configure.'));
      frag.appendChild(acc);

      const about = this._panel('About these settings');
      about.appendChild(mk('div', 'note', 'These settings are yours: saved in Home Assistant for your user, and the same on every device. '
        + 'Anyone who has not changed them sees the card\'s own settings from the dashboard editor.'));
      frag.appendChild(about);
      frag.appendChild(this._acts([
        { icon: 'mdi:restore', label: 'Use the card\'s settings', run: () => this._savePrefs({}) },
      ]));
      frag.appendChild(mk('div', 'note', 'FLEETA Car v' + VERSION + '. Unofficial; not made or endorsed by BlackVue or FLEETA.'));
    }

    /* ---------- Speed ---------- */
    _sheetSpeed(s, frag, name) {
      const h = this._hass;
      const ids = this._ids;
      const speed = ids.speed && h.states[ids.speed];
      const status = ids.status && h.states[ids.status];
      const tracker = h.states[ids.tracker];
      const trip = ids.trip && h.states[ids.trip];
      const unit = (speed && speed.attributes.unit_of_measurement) || 'km/h';
      this._head(s, 'mdi:speedometer', 'Speed', name);
      const cur = speed && isFinite(Number(speed.state)) ? Number(speed.state) : null;
      const driving = status && status.state === 'driving';
      frag.appendChild(this._hero(cur == null ? '-' : num(h, cur, 0), unit + (status && !BAD.includes(status.state) ? ' · ' + this._statusText(status.state).toLowerCase() : '')));
      const heading = Number(tracker && tracker.attributes.heading);
      if (tracker && tracker.attributes.heading != null && isFinite(heading)) {
        frag.appendChild(mk('div', 'sub', driving ? 'Heading ' + compass(heading) : 'Heading ' + compass(heading) + ' when it last moved'));
      }

      // Graph of the last trip, or the last 6 hours.
      const ta = (trip && trip.attributes) || {};
      const tStart = Date.parse(ta.started_at);
      const tEnd = Date.parse(ta.ended_at) || Date.now();
      if (!isFinite(tStart) && s.range === 'trip') s.range = '6h';
      const seg = mk('div', 'seg');
      [['trip', 'Last trip'], ['6h', 'Last 6 h']].forEach(([k, label]) => {
        if (k === 'trip' && !isFinite(tStart)) return;
        const b = mk('button', s.range === k ? 'on' : '', label);
        b.type = 'button';
        b.addEventListener('click', () => { s.range = k; this._fillSheet(true); });
        seg.appendChild(b);
      });
      const rows = s.range === 'trip' ? s.data.speedTrip && s.data.speedTrip[ids.speed] : s.data.speed6h && s.data.speed6h[ids.speed];
      const from = s.range === 'trip' ? tStart : Date.now() - 6 * 3600000;
      const to = s.range === 'trip' ? tEnd : Date.now();
      const pts = rows ? rows.map((r) => ({ t: Math.min(Math.max(r.t, from), to), v: Number(r.s) })).filter((p) => isFinite(p.v)) : null;
      const top = pts && pts.length ? Math.max(...pts.map((p) => p.v)) : null;
      const p = this._panel(s.range === 'trip' ? 'Last trip' : 'Last 6 hours', seg);
      if (!pts) p.appendChild(s.loaded ? mk('div', 'muted', 'No speed history for this time.') : this._loading());
      else if (pts.length < 2) p.appendChild(mk('div', 'muted', 'Not enough readings for a graph.'));
      else {
        p.appendChild(this._chart(pts, from, to, unit));
        const axis = mk('div', 'axis');
        add(axis, mk('span', '', clock(h, new Date(from))), mk('span', '', 'Top ' + num(h, top, 0) + ' ' + unit), mk('span', '', clock(h, new Date(to))));
        p.appendChild(axis);
        p.appendChild(mk('div', 'muted', 'FLEETA sends the speed every few minutes, so this is an outline of the drive.'));
      }
      frag.appendChild(p);

      // Figures for the last trip.
      const tripRows = s.data.speedTrip && s.data.speedTrip[ids.speed];
      const sampled = tripRows ? tripRows.map((r) => Number(r.s)).filter((v) => isFinite(v)) : [];
      const fleetaTop = ta.max_speed_kmh != null ? fromKmh(ta.max_speed_kmh, unit) : null;
      const topTrip = Math.max(sampled.length ? Math.max(...sampled) : -1, fleetaTop != null ? fleetaTop : -1);
      const fig = this._tripFigures(s);
      const tripsRows = s.data.trips && s.data.trips[ids.trip];
      const trips = tripsRows ? this._tripList(tripsRows) : null;
      const todayTrips = trips ? trips.filter((x) => x.start >= dayStart(Date.now())).length : null;
      const evRows = s.data.events && s.data.events[ids.event];
      const evs = evRows ? this._eventList(evRows).filter((x) => SPEED_EVENTS.includes(x.type)) : null;
      frag.appendChild(this._kv([
        ['Top speed, last trip', topTrip >= 0 ? num(h, topTrip, 0) + ' ' + unit : '-'],
        [fig.avgLabel + ', last trip', fig.avg],
        ['Trips today', todayTrips == null ? '…' : String(todayTrips)],
        ['Speed events, 7 days', evs == null ? '…' : evs.length ? String(evs.length) : 'None'],
      ]));
      frag.appendChild(this._acts([
        ids.speed ? { icon: 'mdi:history', label: 'History', run: () => this._sheetMoreInfo(ids.speed) } : null,
      ]));
    }

    _chart(pts, from, to, unit) {
      const W = 320, H = 120;
      const top = Math.max(...pts.map((p) => p.v));
      const max = Math.max(10, Math.ceil((top * 1.1) / 10) * 10);
      const span_ = Math.max(1, to - from);
      const X = (t) => ((t - from) / span_) * W;
      const Y = (v) => H - 4 - (v / max) * (H - 12);
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', 'Speed graph, top ' + Math.round(top) + ' ' + unit);
      const defs = document.createElementNS(NS, 'defs');
      const grad = document.createElementNS(NS, 'linearGradient');
      const gid = 'fg' + Math.random().toString(36).slice(2, 8);
      grad.setAttribute('id', gid); grad.setAttribute('x1', '0'); grad.setAttribute('x2', '0'); grad.setAttribute('y1', '0'); grad.setAttribute('y2', '1');
      [['0', '.5'], ['1', '0']].forEach(([o, op]) => {
        const st = document.createElementNS(NS, 'stop');
        st.setAttribute('offset', o); st.setAttribute('stop-color', '#4b7cff'); st.setAttribute('stop-opacity', op);
        grad.appendChild(st);
      });
      defs.appendChild(grad);
      svg.appendChild(defs);
      [0.5, 1].forEach((f) => {
        const ln = document.createElementNS(NS, 'line');
        ln.setAttribute('x1', '0'); ln.setAttribute('x2', String(W));
        ln.setAttribute('y1', String(Y(max * f))); ln.setAttribute('y2', String(Y(max * f)));
        ln.setAttribute('stroke', 'rgba(160,180,230,.22)'); ln.setAttribute('stroke-dasharray', '4 4');
        ln.setAttribute('vector-effect', 'non-scaling-stroke');
        svg.appendChild(ln);
      });
      const line = pts.map((p) => X(p.t).toFixed(1) + ',' + Y(p.v).toFixed(1)).join(' ');
      const area = document.createElementNS(NS, 'polygon');
      area.setAttribute('points', X(pts[0].t).toFixed(1) + ',' + H + ' ' + line + ' ' + X(pts[pts.length - 1].t).toFixed(1) + ',' + H);
      area.setAttribute('fill', 'url(#' + gid + ')');
      svg.appendChild(area);
      const pl = document.createElementNS(NS, 'polyline');
      pl.setAttribute('points', line);
      pl.setAttribute('fill', 'none'); pl.setAttribute('stroke', '#6f95ff'); pl.setAttribute('stroke-width', '2.5');
      pl.setAttribute('stroke-linejoin', 'round'); pl.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.appendChild(pl);
      const box = add(mk('div', 'chart'), svg);
      const best = pts.reduce((a, p) => (p.v > a.v ? p : a), pts[0]);
      if (best.v > 0) {
        const dot = mk('span', 'dot');
        dot.style.left = (X(best.t) / W * 100) + '%';
        dot.style.top = (Y(best.v) / H * 100) + '%';
        box.appendChild(dot);
      }
      return box;
    }

    // Time actually driving during the last trip (from the Status history), and the average speed.
    // The trip on show: the one picked from Recent trips, else the last trip.
    _tripNow(s) {
      const h = this._hass;
      const ids = this._ids;
      const trip = ids.trip && h.states[ids.trip];
      const ok = !!trip && !BAD.includes(trip.state);
      const ta = (trip && trip.attributes) || {};
      const unit = ta.unit_of_measurement || '';
      const latest = { a: ta, ok, start: Date.parse(ta.started_at), end: Date.parse(ta.ended_at), dist: Number(trip && trip.state), unit, latest: true };
      if (!s || s.trip == null || s.trip === latest.start) return latest;
      const rows = s.data.trips && s.data.trips[ids.trip];
      const x = rows ? this._tripList(rows).find((r) => r.start === s.trip) : null;
      return x ? { a: x.a || {}, ok: true, start: x.start, end: x.end || NaN, dist: x.dist, unit, latest: false } : latest;
    }
    _pickTrip(s, x) {
      if (this._sheet !== s) return;
      const latest = this._tripNow(Object.assign({}, s, { trip: null }));
      const pick = x.start === latest.start ? null : x.start;
      if (pick === (s.trip == null ? null : s.trip)) { s.body.scrollTop = 0; return; }
      s.trip = pick;
      // Fresh map and figures for this trip; the list itself stays.
      if (s.routeMap) { s.routeMap.destroy(); s.routeMap = null; }
      s.mapEl = null;
      s.token += 1;
      s.data = { trips: s.data.trips };
      s.loaded = false;
      this._fillSheet(true);
      s.body.scrollTop = 0;
      this._loadSheet(s);
    }
    _tripFigures(s) {
      const h = this._hass;
      const ids = this._ids;
      const sel = this._tripNow(s);
      const ta = sel.a;
      const tStart = sel.start;
      const tEnd = sel.end || Date.now();
      const dist = sel.dist;
      const dUnit = sel.unit;
      const avgUnit = dUnit === 'mi' ? 'mph' : dUnit === 'km' ? 'km/h' : '';
      const total = Number(ta.duration_minutes) * 60000;
      const rows = s.data.tripStatus && s.data.tripStatus[ids.status];
      let drive = null;
      if (rows && rows.length && isFinite(tStart)) {
        drive = this._stretches(rows, tStart, tEnd).filter((x) => x.s === 'driving')
          .reduce((a, x) => a + Math.max(0, Math.min(x.to, tEnd) - Math.max(x.from, tStart)), 0);
        if (drive < 60000) drive = null;
      }
      const hours = (drive || total) / 3600000;
      const avg = sel.ok && isFinite(dist) && hours > 0 && avgUnit ? num(h, dist / hours, 0) + ' ' + avgUnit : '-';
      return {
        drive,
        stopped: drive != null && total > 0 ? Math.max(0, total - drive) : null,
        avg,
        avgLabel: drive != null ? 'Average while driving' : 'Average speed',
      };
    }

    // Each finished trip once, newest first, from the Last trip sensor's history.
    _tripList(rows) {
      const seen = new Map();
      rows.forEach((r) => {
        const start = Date.parse(r.a && r.a.started_at);
        const dist = Number(r.s);
        if (!isFinite(start) || !isFinite(dist)) return;
        seen.set(start, { start, end: Date.parse(r.a.ended_at) || null, dist, minutes: Number(r.a.duration_minutes), a: r.a });
      });
      return [...seen.values()].sort((a, b) => b.start - a.start);
    }

    // Each dashcam event once, newest first, from the event entity's history.
    _eventList(rows) {
      const seen = new Map();
      rows.forEach((r) => {
        const a = r.a || {};
        const t = Date.parse(a.occurred_at) || Date.parse(r.s);
        if (!a.event_type || !isFinite(t)) return;
        seen.set(a.event_id || String(t), {
          id: a.event_id || null, t, type: a.event_type, video: !!a.has_video && !!a.event_id, channels: evChannels(a.channels),
          speed: a.speed_kmh, lat: a.latitude, lon: a.longitude,
        });
      });
      return [...seen.values()].sort((a, b) => b.t - a.t);
    }

    /* ---------- Last trip ---------- */
    _sheetTrip(s, frag, name) {
      const h = this._hass;
      const ids = this._ids;
      const speed = ids.speed && h.states[ids.speed];
      const sel = this._tripNow(s);
      this._head(s, 'mdi:map-marker-distance', sel.latest ? 'Last trip' : 'Trip', name);
      const ok = sel.ok;
      const ta = sel.a;
      const dUnit = sel.unit;
      const dist = sel.dist;
      frag.appendChild(this._hero(ok && isFinite(dist) ? num(h, dist, 1) : '-', dUnit === 'mi' ? 'miles' : dUnit));
      const tStart = sel.start;
      const tEnd = sel.end;
      if (isFinite(tStart)) {
        const endText = isFinite(tEnd) ? ' → ' + (dayStart(tEnd) === dayStart(tStart) ? clock(h, new Date(tEnd)) : when(h, tEnd)) : '';
        const dur = mins(ta.duration_minutes);
        frag.appendChild(mk('div', 'sub', when(h, tStart) + endText + (dur ? ' · ' + dur : '')));
      } else frag.appendChild(mk('div', 'sub', 'No finished trip yet.'));

      // The trip's own route on the card's map (Home Assistant's map if that cannot load).
      if (this._config.show_map !== false && isFinite(tStart)) {
        const box = mk('div', 'mapbox');
        if (!s.mapEl) {
          s.mapEl = mk('div', 'none', 'Loading map…');
          this._sheetRouteMap(s, tStart, isFinite(tEnd) ? tEnd : Date.now());
        }
        box.appendChild(s.mapEl);
        frag.appendChild(box);
      }

      // Where it started and finished.
      const place = s.data.tripPlace && s.data.tripPlace[ids.tracker];
      const pl = place ? this._stretches(place, tStart - 1800000, (isFinite(tEnd) ? tEnd : Date.now()) + 600000) : null;
      const fromName = this._zoneAt(Number(ta.start_latitude), Number(ta.start_longitude))
        || (ta.start_latitude != null ? 'Unnamed stop' : pl ? this._stopName(this._stateAt(pl, tStart - 60000)) : null);
      const toName = this._zoneAt(Number(ta.end_latitude), Number(ta.end_longitude))
        || (ta.end_latitude != null ? 'Unnamed stop' : pl && isFinite(tEnd) ? this._stopName(this._stateAt(pl, Math.min(tEnd + 60000, Date.now() - 1000))) : null);
      const unit = (speed && speed.attributes.unit_of_measurement) || 'km/h';
      const tripRows = s.data.speedTrip && s.data.speedTrip[ids.speed];
      const sampled = tripRows ? tripRows.map((r) => Number(r.s)).filter((v) => isFinite(v)) : [];
      const fleetaTop = ta.max_speed_kmh != null ? fromKmh(ta.max_speed_kmh, unit) : null;
      const top = Math.max(sampled.length ? Math.max(...sampled) : -1, fleetaTop != null ? fleetaTop : -1);
      const fig = this._tripFigures(s);
      const wait = s.loaded ? '-' : '…';
      frag.appendChild(this._kv([
        ['From', fromName || (s.loaded ? 'Unknown' : '…')],
        ['To', toName || (s.loaded ? 'Unknown' : '…')],
        ['Driving time', fig.drive != null ? span(fig.drive) : wait],
        ['Stopped on the way', fig.stopped != null ? (fig.stopped >= 60000 ? span(fig.stopped) : 'None') : wait],
        [fig.avgLabel, ok ? fig.avg : '-'],
        ['Top speed', top >= 0 ? num(h, top, 0) + ' ' + unit : s.loaded ? '-' : '…'],
      ]));

      // The last 7 days of trips.
      const rows = s.data.trips && s.data.trips[ids.trip];
      const p = this._panel('Recent trips', '7 days');
      if (!rows) p.appendChild(s.loaded ? mk('div', 'muted', 'No trips in the last 7 days.') : this._loading());
      else {
        const list = this._tripList(rows).filter((x) => x.start >= Date.now() - 7 * 86400000).slice(0, 20);
        if (!list.length) p.appendChild(mk('div', 'muted', 'No trips in the last 7 days.'));
        list.forEach((x) => {
          const right = num(h, x.dist, 1) + (dUnit ? ' ' + dUnit : '');
          const row = this._item('mdi:car-arrow-right', when(h, x.start), mins(x.minutes) || '', right);
          row.classList.add('tap');
          if (x.start === tStart) { row.classList.add('sel'); row.setAttribute('aria-current', 'true'); }
          row.tabIndex = 0;
          row.setAttribute('role', 'button');
          row.setAttribute('aria-label', 'Trip ' + when(h, x.start) + ', ' + right + '. Shows this trip.');
          row.appendChild(mkIcon('mdi:chevron-right', 'gi'));
          const go = () => this._pickTrip(s, x);
          row.addEventListener('click', go);
          row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
          p.appendChild(row);
        });
      }
      frag.appendChild(p);
      frag.appendChild(this._acts([
        ids.trip ? { icon: 'mdi:history', label: 'History', run: () => this._sheetMoreInfo(ids.trip) } : null,
      ]));
    }

    /* ---------- Events: the last one, or one picked from the list, with its video ---------- */
    // The event on show: the one picked from Recent events, else the latest.
    _evNow(s) {
      const h = this._hass;
      const ids = this._ids;
      const ev = ids.event && h.states[ids.event];
      const ok = !!ev && !BAD.includes(ev.state);
      const a = (ok && ev.attributes) || {};
      const pic = ids.picture && h.states[ids.picture];
      const pa = (pic && pic.attributes) || {};
      const latest = {
        id: a.event_id || pa.event_id || null,
        type: a.event_type || pa.event_type || null,
        t: Date.parse(a.occurred_at) || Date.parse(pa.occurred_at) || (ok ? Date.parse(ev.state) : NaN),
        video: !!a.has_video && !!a.event_id,
        channels: evChannels(a.channels),
        speed: a.speed_kmh, lat: a.latitude, lon: a.longitude,
        latest: true, ok,
      };
      if (!s.pick || s.pick === latest.id) return latest;
      const rows = s.data.events && s.data.events[ids.event];
      const x = rows ? this._eventList(rows).find((e) => e.id === s.pick) : null;
      return x ? Object.assign({}, x, { latest: false, ok: true }) : latest;
    }
    // The camera picked for an event: the one chosen, else front, else the first it recorded on.
    _evChannel(s, cur) {
      const list = cur.channels.length ? cur.channels : ['front'];
      return s.ch && list.includes(s.ch) ? s.ch : list[0];
    }
    _sheetEvent(s, frag) {
      const h = this._hass;
      const ids = this._ids;
      const speed = ids.speed && h.states[ids.speed];
      const cur = this._evNow(s);
      const ch = this._evChannel(s, cur);
      this._head(s, (cur.type && EVENT_ICON[cur.type]) || 'mdi:cctv', cur.latest ? 'Last event' : 'Event', cur.type ? this._eventText(cur.type) : cur.ok ? 'Event' : 'None yet');

      // The picture FLEETA keeps is for the latest event with video only.
      const pic = ids.picture && h.states[ids.picture];
      const picId = pic && pic.attributes ? pic.attributes.event_id : null;
      const src = cur.latest || (picId && picId === cur.id) ? this._picture() : null;
      const v = s.vid && s.vid.id === cur.id && s.vid.ch === ch ? s.vid : null;
      if (v) frag.appendChild(this._videoBox(s, v));
      else if (src) {
        const z = mk('div', 'zoom');
        const img = mk('img');
        img.alt = 'Dashcam picture of the event';
        img.src = src;
        img.draggable = false;
        add(z, img, mk('span', 'hint', 'Pinch or double-tap to zoom'));
        this._zoomable(z, img);
        if (cur.video) z.appendChild(this._playOverlay(s, cur, ch));
        frag.appendChild(z);
      } else if (cur.video) {
        const box = add(mk('div', 'vbox idle'), this._playOverlay(s, cur, ch));
        frag.appendChild(box);
      } else {
        frag.appendChild(add(mk('div', 'nopic'), mkIcon('mdi:image-off-outline'), mk('span', '', cur.ok ? 'No picture or video for this event' : 'No events yet')));
      }

      const pad = mk('div', 'pad');
      // Which camera to watch, when the event recorded on more than one.
      if (cur.video && cur.channels.length > 1) {
        const seg = mk('div', 'chs');
        seg.setAttribute('role', 'group');
        seg.setAttribute('aria-label', 'Camera');
        cur.channels.forEach((c) => {
          const b = mk('button', c === ch ? 'on' : '', CHANNEL_TEXT[c] || words(c));
          b.type = 'button';
          b.setAttribute('aria-pressed', c === ch ? 'true' : 'false');
          b.addEventListener('click', () => {
            if (c === ch) return;
            s.ch = c;
            // Already watching: switch to the other camera straight away.
            if (s.vid && s.vid.id === cur.id) this._playVideo(s, cur, c);
            else this._fillSheet(true);
          });
          seg.appendChild(b);
        });
        pad.appendChild(seg);
      }

      const t = cur.t;
      const chText = cur.channels.map((c) => CHANNEL_TEXT[c] || words(c));
      const unit = (speed && speed.attributes.unit_of_measurement) || 'km/h';
      const evSpeed = cur.speed != null ? fromKmh(cur.speed, unit) : null;
      let where = cur.lat != null ? this._zoneAt(Number(cur.lat), Number(cur.lon)) || 'Unnamed place' : null;
      if (!where) {
        // No position with the event: use where the car was at that moment.
        const rows = cur.latest ? s.data.evPlace && s.data.evPlace[ids.tracker]
          : s.placeFor && s.placeFor.id === cur.id && s.placeFor.rows ? s.placeFor.rows[ids.tracker] : null;
        const at = rows && isFinite(t) ? this._stateAt(this._stretches(rows, t - 1800000, Date.now()), t) : null;
        const waiting = cur.latest ? !s.loaded : !(s.placeFor && s.placeFor.id === cur.id && s.placeFor.done);
        where = at ? this._zoneText(at) : waiting ? '…' : '-';
      }
      add(pad, this._kv([
        ['When', isFinite(t) ? when(h, t) : '-'],
        ['Video', cur.video ? (chText.length ? chText.join(' + ') : 'Yes') : cur.ok ? 'No video' : '-'],
        ['Speed', evSpeed != null ? num(h, evSpeed, 0) + ' ' + unit : '-'],
        ['Where', where],
      ]));
      if (v && v.state === 'ready' && v.repaired) {
        pad.appendChild(mk('div', 'note', 'FLEETA\'s copy of this clip was damaged. Home Assistant rebuilt it from the frames it could find, so parts may be missing or blocky.'));
      }
      const playing = v && v.state !== 'error';
      add(pad, this._acts([
        cur.video ? { icon: playing ? 'mdi:replay' : 'mdi:play', label: playing ? 'Play again' : 'Play video', primary: true, run: () => this._playVideo(s, cur, ch) } : null,
        v && v.save ? { icon: 'mdi:download', label: 'Save video', run: () => this._saveVideo(v) } : null,
      ]));
      add(pad, this._acts([
        src ? { icon: 'mdi:image-outline', label: 'Save picture', run: () => this._savePicture(src, t) } : null,
        { icon: 'mdi:open-in-new', label: 'FLEETA website', run: () => openUrl(FLEETA_WEB) },
      ]));

      const rows = s.data.events && s.data.events[ids.event];
      const p = this._panel('Recent events', '7 days');
      if (!rows) p.appendChild(s.loaded ? mk('div', 'muted', 'No events in the last 7 days.') : this._loading());
      else {
        const list = this._eventList(rows).filter((x) => x.t >= Date.now() - 7 * 86400000).slice(0, 25);
        if (!list.length) p.appendChild(mk('div', 'muted', 'No events in the last 7 days.'));
        list.forEach((x) => p.appendChild(this._eventRow(s, x, cur)));
      }
      pad.appendChild(p);
      if (ids.event) add(pad, this._acts([{ icon: 'mdi:history', label: 'History', run: () => this._sheetMoreInfo(ids.event) }]));
      frag.appendChild(pad);
    }
    // One event in the list: tap to see it (and play its video).
    _eventRow(s, x, cur) {
      const h = this._hass;
      const name = this._eventText(x.type);
      const row = this._item(EVENT_ICON[x.type] || 'mdi:cctv', name, when(h, x.t), x.video ? 'Video' : '');
      row.classList.add('tap');
      if (cur && x.id && x.id === cur.id) {
        row.classList.add('sel');
        row.setAttribute('aria-current', 'true');
      }
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-label', name + ', ' + when(h, x.t) + (x.video ? '. Plays the video.' : '. Shows the event.'));
      row.appendChild(mkIcon(x.video ? 'mdi:play-circle-outline' : 'mdi:chevron-right', 'gi'));
      const go = () => this._pickEvent(s, x);
      row.addEventListener('click', go);
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      return row;
    }
    _pickEvent(s, x) {
      if (this._sheet !== s) return;
      const latest = this._evNow(Object.assign({}, s, { pick: null }));
      this._stopVideo(s);
      s.pick = x.id && x.id !== latest.id ? x.id : null;
      s.ch = null;
      // Where the car was, if FLEETA sent no position with this event.
      if (s.pick && x.lat == null && isFinite(x.t) && !(s.placeFor && s.placeFor.id === x.id)) {
        const ids = this._ids;
        const pf = { id: x.id, rows: null, done: false };
        s.placeFor = pf;
        this._history([ids.tracker], x.t - 1800000, Math.min(Date.now(), x.t + 300000), false)
          .then((d) => { pf.rows = d; })
          .catch(() => { pf.rows = null; })
          .then(() => { pf.done = true; if (this._sheet === s && s.placeFor === pf) this._fillSheet(true); });
      }
      const cur = this._evNow(s);
      s.body.scrollTop = 0;
      if (cur.video) this._playVideo(s, cur, this._evChannel(s, cur));
      else this._fillSheet(true);
    }
    _playOverlay(s, cur, ch) {
      const b = mk('button', 'playbtn');
      b.type = 'button';
      b.setAttribute('aria-label', 'Play the ' + (CHANNEL_TEXT[ch] || ch).toLowerCase() + ' camera video');
      add(b, mkIcon('mdi:play'));
      b.addEventListener('click', (e) => { e.stopPropagation(); this._playVideo(s, cur, ch); });
      b.addEventListener('touchend', (e) => e.stopPropagation());
      b.addEventListener('dblclick', (e) => e.stopPropagation());
      return b;
    }
    _videoBox(s, v) {
      const box = mk('div', 'vbox');
      if (v.state === 'loading') {
        add(box, add(mk('div', 'vmsg'), mk('div', 'spin'), mk('span', '', 'Getting the ' + (CHANNEL_TEXT[v.ch] || v.ch).toLowerCase() + ' camera video from FLEETA…')));
      } else if (v.state === 'error') {
        add(box, add(mk('div', 'vmsg err'), mkIcon('mdi:video-off-outline'), mk('span', '', v.msg)));
      } else {
        v.resume = !!v.el && !v.el.paused && !v.el.ended && v.el.isConnected;
        box.appendChild(v.el);
        if (v.muted) box.appendChild(mk('div', 'snd', 'Sound off: tap the speaker'));
      }
      return box;
    }
    // Ask Home Assistant for the clip (it fetches it from FLEETA once), then play it here.
    async _playVideo(s, cur, ch) {
      if (this._sheet !== s || !cur || !cur.id || !cur.video) return;
      this._stopVideo(s);
      const v = { id: cur.id, ch, state: 'loading', el: null, save: null, msg: '', muted: false, resume: false, name: clipName(cur.t, ch) };
      s.vid = v;
      s.ch = ch;
      this._fillSheet(true);
      s.body.scrollTop = 0;
      try {
        const r = await this._hass.callWS({ type: 'fleeta/event_video', entity_id: this._ids.tracker, event_id: cur.id, channel: ch, name: v.name });
        if (this._sheet !== s || s.vid !== v) return;
        const url = clipUrl(r && r.url);
        if (!url) throw new Error('');
        const el = document.createElement('video');
        el.className = 'vplay';
        el.controls = true;
        el.playsInline = true;
        el.setAttribute('playsinline', '');
        el.setAttribute('webkit-playsinline', '');
        el.preload = 'auto';
        el.addEventListener('error', () => {
          if (s.vid !== v || !el.getAttribute('src')) return;
          v.state = 'error';
          v.msg = 'The video would not play here. Use Save video to keep it, or open the FLEETA website.';
          this._fillSheet(true);
        });
        el.src = url;
        v.el = el;
        v.save = clipUrl(r.download_url);
        v.repaired = r.repaired === true;
        v.state = 'ready';
        this._fillSheet(true);
        // The tap that asked for it was a moment ago, so a phone may only allow playing without sound.
        const p = el.play();
        if (p && p.catch) {
          p.catch(() => {
            if (s.vid !== v) return;
            el.muted = true;
            v.muted = true;
            const q = el.play();
            if (q && q.catch) q.catch(() => {});
            this._fillSheet(true);
          });
        }
      } catch (e) {
        if (this._sheet !== s || s.vid !== v) return;
        v.state = 'error';
        const said = e && typeof e.message === 'string' ? clean(e.message) : '';
        v.msg = said && said.length > 8 ? said : 'The video could not be fetched. Try again shortly.';
        this._fillSheet(true);
      }
    }
    _stopVideo(s) {
      const v = s && s.vid;
      if (!v) return;
      s.vid = null;
      if (v.el) {
        try { v.el.pause(); v.el.removeAttribute('src'); v.el.load(); } catch (e) { /* already gone */ }
      }
    }
    _saveVideo(v) {
      if (!v || !v.save) return;
      const a = document.createElement('a');
      a.href = v.save;
      a.download = v.name + '.mp4';
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }

    async _savePicture(src, t) {
      const d = new Date(isFinite(t) ? t : Date.now());
      const stamp = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
        + '_' + String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0');
      try {
        const r = await fetch(src, { credentials: 'same-origin' });
        if (!r.ok) throw new Error('fetch failed');
        const blob = await r.blob();
        const ext = /png/.test(blob.type) ? 'png' : /webp/.test(blob.type) ? 'webp' : 'jpg';
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'dashcam-event-' + stamp + '.' + ext;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch (e) {
        openUrl(src);
      }
    }

    // Pinch, double-tap or double-click to zoom; drag to look around. At normal size the screen scrolls as usual.
    _zoomable(box, img) {
      const z = { s: 1, x: 0, y: 0 };
      const apply = () => {
        img.style.transform = 'translate(' + z.x + 'px,' + z.y + 'px) scale(' + z.s + ')';
        box.classList.toggle('zoomed', z.s > 1);
        box.style.touchAction = z.s > 1 ? 'none' : 'pan-y';
      };
      const limit = () => {
        const r = box.getBoundingClientRect();
        const mx = (r.width * (z.s - 1)) / 2, my = (r.height * (z.s - 1)) / 2;
        z.x = Math.max(-mx, Math.min(mx, z.x));
        z.y = Math.max(-my, Math.min(my, z.y));
      };
      const zoomAt = (cx, cy, s) => {
        const r = box.getBoundingClientRect();
        const px = cx - r.left - r.width / 2 - z.x, py = cy - r.top - r.height / 2 - z.y;
        const k = s / z.s;
        z.x -= px * (k - 1);
        z.y -= py * (k - 1);
        z.s = s;
        if (z.s <= 1.02) { z.s = 1; z.x = 0; z.y = 0; }
        limit();
        apply();
      };
      const toggle = (cx, cy) => { if (z.s > 1) { z.s = 1; z.x = 0; z.y = 0; apply(); } else zoomAt(cx, cy, 2.5); };
      let pinch = null, pan = null, lastTap = 0, tapX = 0, tapY = 0, moved = false;
      const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      box.addEventListener('touchstart', (e) => {
        moved = false;
        if (e.touches.length === 2) {
          pinch = { d: dist(e.touches[0], e.touches[1]), s: z.s, cx: (e.touches[0].clientX + e.touches[1].clientX) / 2, cy: (e.touches[0].clientY + e.touches[1].clientY) / 2 };
          pan = null;
        } else if (e.touches.length === 1 && z.s > 1) {
          pan = { x: e.touches[0].clientX - z.x, y: e.touches[0].clientY - z.y };
        }
      }, { passive: true });
      box.addEventListener('touchmove', (e) => {
        if (pinch && e.touches.length === 2) {
          e.preventDefault();
          moved = true;
          const s = Math.max(1, Math.min(5, pinch.s * dist(e.touches[0], e.touches[1]) / pinch.d));
          zoomAt(pinch.cx, pinch.cy, s);
        } else if (pan && e.touches.length === 1) {
          e.preventDefault();
          moved = true;
          z.x = e.touches[0].clientX - pan.x;
          z.y = e.touches[0].clientY - pan.y;
          limit();
          apply();
        } else if (e.touches.length === 1) moved = true;
      }, { passive: false });
      box.addEventListener('touchend', (e) => {
        if (e.touches.length < 2) pinch = null;
        if (e.touches.length === 0) pan = null;
        if (e.touches.length || moved || e.changedTouches.length !== 1) return;
        const c = e.changedTouches[0];
        const now = Date.now();
        if (now - lastTap < 320 && Math.hypot(c.clientX - tapX, c.clientY - tapY) < 30) {
          e.preventDefault();
          toggle(c.clientX, c.clientY);
          lastTap = 0;
        } else { lastTap = now; tapX = c.clientX; tapY = c.clientY; }
      });
      box.addEventListener('dblclick', (e) => { e.preventDefault(); toggle(e.clientX, e.clientY); });
      box.addEventListener('wheel', (e) => {
        if (!e.ctrlKey && z.s === 1) return;
        e.preventDefault();
        zoomAt(e.clientX, e.clientY, Math.max(1, Math.min(5, z.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15))));
      }, { passive: false });
      let drag = null;
      box.addEventListener('mousedown', (e) => {
        if (z.s <= 1 || e.button !== 0) return;
        e.preventDefault();
        drag = { x: e.clientX - z.x, y: e.clientY - z.y };
      });
      const onMove = (e) => { if (!drag) return; z.x = e.clientX - drag.x; z.y = e.clientY - drag.y; limit(); apply(); };
      const onUp = () => { drag = null; };
      box.addEventListener('mousemove', onMove);
      box.addEventListener('mouseup', onUp);
      box.addEventListener('mouseleave', onUp);
      apply();
    }
  }

  customElements.define(TAG, FleetaCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: TAG,
    name: 'FLEETA Car',
    description: 'Your BlackVue dashcam car: map, route, status, speed, last trip, places stopped and the last camera event with its picture, with a detail screen for each.',
    preview: true,
    documentationURL: 'https://github.com/0xwilko/ha-fleeta',
  });
  console.info('%c FLEETA CAR %c v' + VERSION + ' ', 'background:#2d5bff;color:#fff;font-weight:700;border-radius:3px 0 0 3px', 'background:#0e1834;color:#fff;border-radius:0 3px 3px 0');
})();
