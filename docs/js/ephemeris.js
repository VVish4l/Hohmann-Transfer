// ------------------------------------------------------------
// Lunar ephemeris adapter
// Loads Astronomy Engine in the browser and exposes a tiny API.
// ------------------------------------------------------------

const KM_PER_AU = 149597870.7;
const ENGINE_URL = "https://cdn.jsdelivr.net/npm/astronomy-engine@2.1.19/astronomy.browser.min.js";
let astronomyPromise = null;

async function loadAstronomyEngine() {
  if (window.Astronomy) return window.Astronomy;
  if (astronomyPromise) return astronomyPromise;

  astronomyPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = ENGINE_URL;
    script.async = true;
    script.onload = () => {
      if (window.Astronomy) resolve(window.Astronomy);
      else reject(new Error("Astronomy Engine loaded but was not found."));
    };
    script.onerror = () => reject(new Error("Could not load Astronomy Engine."));
    document.head.appendChild(script);
  });

  return astronomyPromise;
}

function asDate(value) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid date: ${value}`);
  return date;
}

export async function moonPosition(date) {
  const Astronomy = await loadAstronomyEngine();
  const time = asDate(date);
  const vector = Astronomy.GeoMoon(time);

  return [
    vector.x * KM_PER_AU,
    vector.y * KM_PER_AU,
    vector.z * KM_PER_AU,
  ];
}

export async function moonState(date) {
  const position = await moonPosition(date);
  const [x, y, z] = position;
  const distance = Math.hypot(x, y, z);

  return {
    position,
    distance,
    rightAscension: Math.atan2(y, x),
    declination: Math.asin(z / distance),
  };
}
