// ------------------------------------------------------------
// Moon ephemeris
//
// Uses Astronomy Engine to calculate the Moon's geocentric
// position, then converts the result from AU to km.
//
// Output coordinate system:
//   J2000 equatorial coordinates
//
// Output units:
//   kilometres
// ------------------------------------------------------------

const KM_PER_AU = 149597870.7;

// Astronomy Engine browser build.
//
// We use the browser build rather than an npm import because
// this project is deployed as a static GitHub Pages site.
const ASTRONOMY_ENGINE_URL =
  "https://cdn.jsdelivr.net/npm/astronomy-engine@2.1.19/astronomy.browser.min.js";

// Cache the loading promise so the library is downloaded only once.
let astronomyPromise = null;

async function loadAstronomyEngine() {
  if (!astronomyPromise) {
    astronomyPromise = new Promise((resolve, reject) => {
      // Don't load it twice if another part of the app already did.
      if (window.Astronomy) {
        resolve(window.Astronomy);
        return;
      }

      const script = document.createElement("script");
      script.src = ASTRONOMY_ENGINE_URL;
      script.async = true;

      script.onload = () => {
        if (window.Astronomy) {
          resolve(window.Astronomy);
        } else {
          reject(new Error("Astronomy Engine loaded but was not found."));
        }
      };

      script.onerror = () => {
        reject(new Error("Failed to load Astronomy Engine."));
      };

      document.head.appendChild(script);
    });
  }

  return astronomyPromise;
}

/**
 * Return the Moon's geocentric position in J2000 equatorial
 * coordinates.
 *
 * @param {Date|string|number} date
 *   A JavaScript Date, ISO date string, or timestamp.
 *
 * @returns {Promise<number[]>}
 *   [x, y, z] in kilometres.
 */
export async function moonPosition(date) {
  const Astronomy = await loadAstronomyEngine();

  const time = date instanceof Date ? date : new Date(date);

  if (Number.isNaN(time.getTime())) {
    throw new Error(`Invalid date passed to moonPosition(): ${date}`);
  }

  const vector = Astronomy.GeoMoon(time);

  return [
    vector.x * KM_PER_AU,
    vector.y * KM_PER_AU,
    vector.z * KM_PER_AU,
  ];
}

/**
 * Return the Moon's position together with useful derived values.
 *
 * @param {Date|string|number} date
 * @returns {Promise<Object>}
 */
export async function moonState(date) {
  const position = await moonPosition(date);

  const [x, y, z] = position;

  const distance = Math.sqrt(x * x + y * y + z * z);

  const rightAscension = Math.atan2(y, x);
  const declination = Math.asin(z / distance);

  return {
    position,
    distance,
    rightAscension,
    declination,
  };
}