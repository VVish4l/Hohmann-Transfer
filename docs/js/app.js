import * as P from "./physics.js";
import { moonState } from "./ephemeris.js";

const CONFIG = {
  searchDays: 30,
  stepHours: 1,
  parkingAltitudeKm: 200,
  targetAltitudeKm: 20,
  propellantMassKg: 1000,
  ispSeconds: 300,
};

const $ = id => document.getElementById(id);

const state = {
  latitude: 13.0827,
  longitude: 80.2707,
  marker: null,
  best: null,
  samples: [],
  simulationPlaying: false,
  simulationStart: 0,
  simulationElapsed: 0,
  animationId: null,
};

const map = L.map("map", { worldCopyJump: true }).setView([20, 0], 2);

L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: "&copy; OpenStreetMap contributors",
  maxZoom: 18,
}).addTo(map);

/* ---------- launch site ---------- */

function setStatus(text) {
  $("status").textContent = text;
}

function setMarker(lat, lon, zoom = null) {
  if (state.marker) state.marker.setLatLng([lat, lon]);
  else state.marker = L.marker([lat, lon]).addTo(map);
  if (zoom !== null) map.setView([lat, lon], zoom);
}

function readCoordinates() {
  const latitude = Number($("latitude").value);
  const longitude = Number($("longitude").value);

  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw new Error("Latitude must be between -90 and 90.");
  }

  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new Error("Longitude must be between -180 and 180.");
  }

  return { latitude, longitude };
}

function updateSiteSummary() {
  const el = $("site-summary");
  if (el) {
    el.textContent =
      `Launch site: ${state.latitude.toFixed(4)}°, ${state.longitude.toFixed(4)}°`;
  }
}

function setCoordinates(latitude, longitude, zoom = null) {
  state.latitude = latitude;
  state.longitude = longitude;
  $("latitude").value = latitude.toFixed(4);
  $("longitude").value = longitude.toFixed(4);
  setMarker(latitude, longitude, zoom);
  updateSiteSummary();
}

map.on("click", e => {
  setCoordinates(e.latlng.lat, e.latlng.lng);
});

$("use-coordinates").addEventListener("click", () => {
  try {
    const { latitude, longitude } = readCoordinates();
    setCoordinates(latitude, longitude, 6);
    setStatus("READY");
  } catch (error) {
    setStatus("CHECK INPUT");
    alert(error.message);
  }
});

$("spaceport").addEventListener("change", e => {
  if (!e.target.value) return;

  const [latitude, longitude] = e.target.value.split(",").map(Number);
  setCoordinates(latitude, longitude, 8);
  setStatus("READY");
});

/* ---------- formatting ---------- */

function formatDate(date) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function formatTime(date) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  }).format(date);
}

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function angleDifference(from, to) {
  return (
    (to - from + Math.PI) %
      (2 * Math.PI)
    - Math.PI
  );
}

/* ---------- launch-window calculation ---------- */

async function evaluateLaunch(date) {
  const departureMoon = await moonState(date);

  const targetRadius =
    departureMoon.distance -
    P.R_MOON +
    CONFIG.targetAltitudeKm;

  const transfer = P.hohmannTransfer(
    CONFIG.parkingAltitudeKm,
    targetRadius
  );

  const arrivalDate = new Date(
    date.getTime() + transfer.transferTimeSeconds * 1000
  );

  const arrivalMoon = await moonState(arrivalDate);

  const site = P.launchSiteInertialVector(
    state.latitude,
    state.longitude,
    date
  );

  const oppositeSite = P.scale(P.normalize(site), -1);
  const moonArrivalUnit = P.normalize(arrivalMoon.position);

  const phaseErrorDeg = P.toDegrees(
    P.angleBetween(oppositeSite, moonArrivalUnit)
  );

  let planeCross = P.cross(site, moonArrivalUnit);

  if (P.magnitude(planeCross) < 1e-9) {
    planeCross = P.cross(site, [0, 0, 1]);
  }

  const planeNormal = P.normalize(planeCross);
  const planeInclination = P.toDegrees(
    P.angleBetween(planeNormal, [0, 0, 1])
  );

  let departureTangent = P.normalize(
    P.cross(planeNormal, site)
  );

  const rotationVelocity = P.earthRotationVelocity(site);

  if (P.dot(departureTangent, rotationVelocity) < 0) {
    departureTangent = P.scale(departureTangent, -1);
  }

  const freeRotation = Math.max(
    0,
    P.dot(rotationVelocity, departureTangent)
  );

  const idealSurfaceInjection = Math.max(
    0,
    transfer.transferVelocity - freeRotation
  );

  const fuelKg = P.getFuel(
    CONFIG.propellantMassKg,
    CONFIG.ispSeconds,
    idealSurfaceInjection
  );

  return {
    date,
    arrivalDate,
    departureMoon,
    arrivalMoon,
    transfer,
    phaseErrorDeg,
    planeInclination,
    freeRotation,
    idealSurfaceInjection,
    fuelKg,
    score: phaseErrorDeg + idealSurfaceInjection * 1e-3,
    site,
  };
}

async function searchWindow(startDate) {
  const results = [];
  const steps = Math.floor(
    CONFIG.searchDays * 24 / CONFIG.stepHours
  );
  const batchSize = 8;

  for (let start = 0; start <= steps; start += batchSize) {
    const jobs = [];

    for (
      let i = start;
      i < Math.min(start + batchSize, steps + 1);
      i++
    ) {
      jobs.push(
        evaluateLaunch(
          new Date(
            startDate.getTime() +
            i * CONFIG.stepHours * 3600000
          )
        )
      );
    }

    const batch = await Promise.all(jobs);
    results.push(...batch);

    setStatus(
      `SEARCH ${Math.round(
        100 * Math.min(steps + 1, start + batch.length) / (steps + 1)
      )}%`
    );
  }

  return results.sort((a, b) => a.score - b.score);
}

/* ---------- results ---------- */

function renderResults(best) {
  $("result-date").textContent = formatDate(best.date);
  $("result-time").textContent = `${formatTime(best.date)} UTC`;
  $("result-phase").textContent = best.phaseErrorDeg.toFixed(3);
  $("result-dv").textContent = best.idealSurfaceInjection.toFixed(3);
  $("result-transfer").textContent =
    (best.transfer.transferTimeSeconds / 86400).toFixed(2);
  $("result-inclination").textContent =
    best.planeInclination.toFixed(2);
  $("result-fuel").textContent =
    Math.round(best.fuelKg).toLocaleString();
}

/* ---------- daily chart ---------- */

function dailyBestSamples(samples) {
  const byDay = new Map();

  for (const sample of samples) {
    const key = sample.date.toISOString().slice(0, 10);
    const current = byDay.get(key);

    if (!current || sample.score < current.score) {
      byDay.set(key, sample);
    }
  }

  return [...byDay.values()].sort((a, b) => a.date - b.date);
}

function drawDailyChart(samples, best) {
  samples = dailyBestSamples(samples);

  const canvas = $("daily-chart");
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 1200;
  const height = 360;

  canvas.width = width * dpr;
  canvas.height = height * dpr;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  if (!samples.length) return;

  const pad = { left: 54, right: 24, top: 22, bottom: 42 };
  const w = width - pad.left - pad.right;
  const h = height - pad.top - pad.bottom;
  const maxY = Math.max(...samples.map(s => s.phaseErrorDeg), 1);

  ctx.fillStyle = "#0a0e18";
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = "rgba(255,255,255,.07)";
  ctx.lineWidth = 1;

  for (let i = 0; i <= 4; i++) {
    const y = pad.top + h * i / 4;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();
  }

  ctx.fillStyle = "#8790a5";
  ctx.font = "12px system-ui";
  ctx.textAlign = "right";

  for (let i = 0; i <= 4; i++) {
    const value = maxY * (1 - i / 4);
    const y = pad.top + h * i / 4 + 4;
    ctx.fillText(`${value.toFixed(1)}°`, pad.left - 8, y);
  }

  const maxIndex = samples.length - 1;
  const xFor = i =>
    pad.left + w * i / Math.max(1, maxIndex);

  const yFor = value =>
    pad.top + h * (1 - clamp(value / maxY, 0, 1));

  ctx.strokeStyle = "#8bd3ff";
  ctx.lineWidth = 3;
  ctx.beginPath();

  samples.forEach((sample, i) => {
    const x = xFor(i);
    const y = yFor(sample.phaseErrorDeg);

    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });

  ctx.stroke();

  const bestIndex = samples.findIndex(
    s => s.date.getTime() === best.date.getTime()
  );

  if (bestIndex >= 0) {
    const x = xFor(bestIndex);
    const y = yFor(best.phaseErrorDeg);

    ctx.fillStyle = "#b99cff";
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = "#8790a5";
  ctx.textAlign = "center";

  const labelCount = Math.min(6, samples.length);

  for (let i = 0; i < labelCount; i++) {
    const index = Math.round(
      i * maxIndex / Math.max(1, labelCount - 1)
    );

    ctx.fillText(
      formatDate(samples[index].date),
      xFor(index),
      height - 12
    );
  }
}

/* ---------- trajectory ---------- */

function drawTrajectory() {
  const canvas = $("trajectory");
  if (!canvas) return;

  const ctx = canvas.getContext("2d");
  const width = canvas.clientWidth || 1200;
  const height = Math.max(500, Math.round(width * 0.55));
  const dpr = window.devicePixelRatio || 1;

  canvas.width = width * dpr;
  canvas.height = height * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const cx = width * 0.5;
  const cy = height * 0.5;

  const moonOrbitPx =
    Math.min(width, height) * 0.34;

  const earthPx =
    moonOrbitPx * 0.11;

  const moonPx =
    moonOrbitPx * 0.035;

  const transfer = state.best?.transfer;
  const elapsed = transfer ? state.simulationElapsed : 0;

  const transferTime =
    transfer?.transferTimeSeconds || 1;

  const progress = clamp(
    elapsed / transferTime,
    0,
    1
  );

  /* background */

  ctx.fillStyle = "#02040a";
  ctx.fillRect(0, 0, width, height);

  const starCount =
  Math.floor(width * height / 8500);

  for (let i = 0; i < starCount; i++) {
    const x = Math.random() * width;
    const y = Math.random() * height;
    const size = Math.random() < 0.08 ? 1.4 : 0.7;
    const alpha = 0.2 + Math.random() * 0.6;

    ctx.fillStyle =
      `rgba(255,255,255,${alpha})`;

    ctx.beginPath();
    ctx.arc(
      x,
      y,
      size,
      0,
      Math.PI * 2
    );
    ctx.fill();
  }

  /* moon departure and arrival directions */

  const departureAngle = state.best
    ? Math.atan2(
        state.best.departureMoon.position[1],
        state.best.departureMoon.position[0]
      )
    : 0;

  const arrivalAngle = state.best
    ? Math.atan2(
        state.best.arrivalMoon.position[1],
        state.best.arrivalMoon.position[0]
      )
    : departureAngle;

  /*
   * Interpolate between the actual departure and arrival
   * directions so the Moon ends exactly where the transfer
   * is supposed to arrive.
   */
  const moonAngle =
    departureAngle + angleDifference(departureAngle, arrivalAngle) * progress;

  const moonX =
    cx + Math.cos(moonAngle) * moonOrbitPx;

  const moonY =
    cy + Math.sin(moonAngle) * moonOrbitPx;

  /* moon orbit */

  ctx.strokeStyle = "rgba(255,255,255,.13)";
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 8]);

  ctx.beginPath();
  ctx.arc(
    cx,
    cy,
    moonOrbitPx,
    0,
    Math.PI * 2
  );
  ctx.stroke();

  ctx.setLineDash([]);

  /* earth rotation */

  const rotationAngle =
    2 * Math.PI *
    elapsed /
    P.EARTH_ROTATION_PERIOD;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotationAngle);

  ctx.strokeStyle = "rgba(255,255,255,.20)";
  ctx.lineWidth = 1.2;

  ctx.beginPath();
  ctx.ellipse(
    0,
    0,
    earthPx * 0.32,
    earthPx,
    0,
    0,
    Math.PI * 2
  );
  ctx.stroke();

  ctx.restore();

  /* launch-site point */

  const latitude =
    state.latitude * Math.PI / 180;

  const longitude =
    state.longitude * Math.PI / 180;

  const siteAngle =
    longitude + rotationAngle;

  const siteX =
    cx +
    Math.cos(siteAngle) *
    earthPx *
    Math.cos(latitude);

  const siteY =
    cy +
    Math.sin(siteAngle) *
    earthPx *
    Math.cos(latitude);

  /* earth */

  const earthGlow =
    ctx.createRadialGradient(
      cx,
      cy,
      0,
      cx,
      cy,
      earthPx * 2.8
    );

  earthGlow.addColorStop(
    0,
    "rgba(80,170,255,.23)"
  );

  earthGlow.addColorStop(
    1,
    "rgba(80,170,255,0)"
  );

  ctx.fillStyle = earthGlow;
  ctx.beginPath();
  ctx.arc(cx, cy, earthPx * 2.8, 0, Math.PI * 2);
  ctx.fill();

  const earthGradient =
    ctx.createRadialGradient(
      cx - earthPx * 0.35,
      cy - earthPx * 0.35,
      1,
      cx,
      cy,
      earthPx * 1.25
    );

  earthGradient.addColorStop(0, "#e9f8ff");
  earthGradient.addColorStop(0.4, "#4ea4ed");
  earthGradient.addColorStop(0.72, "#1d4f9a");
  earthGradient.addColorStop(1, "#0c173b");

  ctx.fillStyle = earthGradient;
  ctx.beginPath();
  ctx.arc(cx, cy, earthPx, 0, Math.PI * 2);
  ctx.fill();

  /* rotating night side */

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotationAngle);

  const nightGradient =
    ctx.createLinearGradient(
      -earthPx,
      0,
      earthPx,
      0
    );

  nightGradient.addColorStop(
    0,
    "rgba(0,0,20,.70)"
  );

  nightGradient.addColorStop(
    0.5,
    "rgba(0,0,20,.05)"
  );

  nightGradient.addColorStop(
    1,
    "rgba(0,0,20,0)"
  );

  ctx.fillStyle = nightGradient;
  ctx.beginPath();
  ctx.arc(0, 0, earthPx, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  /* transfer ellipse */

  let spacecraftX = cx;
  let spacecraftY = cy;
  let distanceKm = transfer?.r1 || P.R_EARTH;

  if (transfer) {
    const a = transfer.semiMajorAxis;
    const e = 1 - transfer.r1 / a;
    const scale = moonOrbitPx / transfer.r2;
    const orbitAngle = arrivalAngle + Math.PI;

    ctx.strokeStyle = "rgba(139,211,255,.18)";
    ctx.lineWidth = 10;
    ctx.beginPath();

    for (let i = 0; i <= 220; i++) {
      const theta = Math.PI * i / 220;
      const r =
        a * (1 - e * e) /
        (1 + e * Math.cos(theta));

      const angle = orbitAngle + theta;

      const x =
        cx + Math.cos(angle) * r * scale;

      const y =
        cy + Math.sin(angle) * r * scale;

      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }

    ctx.stroke();

    ctx.strokeStyle = "rgba(139,211,255,.70)";
    ctx.lineWidth = 2;
    ctx.beginPath();

    for (let i = 0; i <= 220; i++) {
      const theta = Math.PI * i / 220;
      const r =
        a * (1 - e * e) /
        (1 + e * Math.cos(theta));

      const angle = orbitAngle + theta;

      const x =
        cx + Math.cos(angle) * r * scale;

      const y =
        cy + Math.sin(angle) * r * scale;

      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }

    ctx.stroke();

    /*
     * Kepler propagation.
     *
     * M = n t
     * M = E - e sin(E)
     */
    const n =
      Math.sqrt(
        P.MU_EARTH /
        Math.pow(a, 3)
      );

    const M =
      n * elapsed;

    let E = M;

    for (let i = 0; i < 12; i++) {
      E -=
        (
          E - e * Math.sin(E) - M
        ) /
        (
          1 - e * Math.cos(E)
        );
    }

    const xOrbit =
      a * (
        Math.cos(E) - e
      );

    const yOrbit =
      a *
      Math.sqrt(1 - e * e) *
      Math.sin(E);

    distanceKm =
      Math.sqrt(
        xOrbit * xOrbit +
        yOrbit * yOrbit
      );

    spacecraftX =
      cx +
      (
        xOrbit * Math.cos(orbitAngle) -
        yOrbit * Math.sin(orbitAngle)
      ) * scale;

    spacecraftY =
      cy +
      (
        xOrbit * Math.sin(orbitAngle) +
        yOrbit * Math.cos(orbitAngle)
      ) * scale;

    /* spacecraft trail */

    if (progress > 0) {
      ctx.strokeStyle = "#ffd66b";
      ctx.lineWidth = 2;
      ctx.beginPath();

      for (let i = 0; i <= 160; i++) {
        const m =
          Math.PI *
          progress *
          i / 160;

        let eAnomaly = m;

        for (let j = 0; j < 10; j++) {
          eAnomaly -=
            (
              eAnomaly -
              e * Math.sin(eAnomaly) -
              m
            ) /
            (
              1 -
              e * Math.cos(eAnomaly)
            );
        }

        const x =
          a *
          (
            Math.cos(eAnomaly) - e
          );

        const y =
          a *
          Math.sqrt(1 - e * e) *
          Math.sin(eAnomaly);

        const px =
          cx +
          (
            x * Math.cos(orbitAngle) -
            y * Math.sin(orbitAngle)
          ) * scale;

        const py =
          cy +
          (
            x * Math.sin(orbitAngle) +
            y * Math.cos(orbitAngle)
          ) * scale;

        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }

      ctx.stroke();
    }
  }

  /* launch marker */

  ctx.fillStyle = "#ffd66b";
  ctx.shadowColor = "rgba(255,214,107,.95)";
  ctx.shadowBlur = 16;

  ctx.beginPath();
  ctx.arc(siteX, siteY, 4, 0, Math.PI * 2);
  ctx.fill();

  ctx.shadowBlur = 0;

  /* moon */

  const moonGlow =
    ctx.createRadialGradient(
      moonX,
      moonY,
      0,
      moonX,
      moonY,
      moonPx * 4
    );

  moonGlow.addColorStop(
    0,
    "rgba(255,255,255,.18)"
  );

  moonGlow.addColorStop(
    1,
    "rgba(255,255,255,0)"
  );

  ctx.fillStyle = moonGlow;
  ctx.beginPath();
  ctx.arc(
    moonX,
    moonY,
    moonPx * 4,
    0,
    Math.PI * 2
  );
  ctx.fill();

  const moonGradient =
    ctx.createRadialGradient(
      moonX - moonPx * 0.3,
      moonY - moonPx * 0.3,
      1,
      moonX,
      moonY,
      moonPx * 1.4
    );

  moonGradient.addColorStop(0, "#ffffff");
  moonGradient.addColorStop(0.65, "#b9bec8");
  moonGradient.addColorStop(1, "#626873");

  ctx.fillStyle = moonGradient;
  ctx.beginPath();
  ctx.arc(
    moonX,
    moonY,
    moonPx,
    0,
    Math.PI * 2
  );
  ctx.fill();

  /* spacecraft */

  ctx.fillStyle = "#ffd66b";
  ctx.shadowColor = "rgba(255,214,107,.95)";
  ctx.shadowBlur = 20;

  ctx.beginPath();
  ctx.arc(
    spacecraftX,
    spacecraftY,
    5,
    0,
    Math.PI * 2
  );
  ctx.fill();

  ctx.shadowBlur = 0;

  /* labels */

  ctx.fillStyle = "#e6edf9";
  ctx.font = "700 12px system-ui";

  ctx.fillText(
    "EARTH",
    cx + earthPx + 12,
    cy - earthPx * 0.65
  );

  ctx.fillText(
    "LAUNCH SITE",
    siteX + 9,
    siteY - 8
  );

  ctx.fillText(
    "MOON",
    moonX + moonPx + 10,
    moonY - 8
  );

  ctx.fillText(
    "SPACECRAFT",
    spacecraftX + 9,
    spacecraftY - 9
  );

  if ($("sim-time")) {
    $("sim-time").textContent =
      `${(elapsed / 86400).toFixed(2)} d`;
  }

  if ($("sim-distance")) {
    $("sim-distance").textContent =
      `${Math.round(distanceKm).toLocaleString()} km`;
  }
}

/* ---------- simulation controls ---------- */

function resetSimulation() {
  state.simulationPlaying = false;
  state.simulationStart = 0;
  state.simulationElapsed = 0;

  cancelAnimationFrame(
    state.animationId
  );

  $("play-toggle").textContent = "Play";
  drawTrajectory();
}

function animationLoop(timestamp) {
  if (!state.simulationPlaying || !state.best) {
    return;
  }

  if (!state.simulationStart) {
    state.simulationStart = timestamp;
  }

  const realSeconds =
    (timestamp - state.simulationStart) / 1000;

  state.simulationElapsed =
    (realSeconds / 55) *
    state.best.transfer.transferTimeSeconds;

  if (
    state.simulationElapsed >=
    state.best.transfer.transferTimeSeconds
  ) {
    state.simulationElapsed =
      state.best.transfer.transferTimeSeconds;

    state.simulationPlaying = false;
    $("play-toggle").textContent = "Play";
  }

  drawTrajectory();

  state.animationId =
    requestAnimationFrame(
      animationLoop
    );
}

$("play-toggle").addEventListener(
  "click",
  () => {
    if (!state.best) return;

    state.simulationPlaying =
      !state.simulationPlaying;

    $("play-toggle").textContent =
      state.simulationPlaying
        ? "Pause"
        : "Play";

    if (state.simulationPlaying) {
      state.simulationStart =
        performance.now()
        -
        (
          state.simulationElapsed /
          state.best.transfer.transferTimeSeconds
        )
        * 55
        * 1000;

      cancelAnimationFrame(
        state.animationId
      );

      state.animationId =
        requestAnimationFrame(
          animationLoop
        );
    }
  }
);

$("reset-sim").addEventListener(
  "click",
  resetSimulation
);

/* ---------- find best window ---------- */

$("find-window").addEventListener(
  "click",
  async () => {
    const button =
      $("find-window");

    button.disabled = true;
    setStatus("LOADING EPHEMERIS");

    try {
      const {
        latitude,
        longitude,
      } = readCoordinates();

      state.latitude = latitude;
      state.longitude = longitude;

      updateSiteSummary();

      const candidates =
        await searchWindow(
          new Date()
        );

      state.samples = candidates;
      state.best = candidates[0];

      if (!state.best) {
        throw new Error(
          "No launch-window candidate was found."
        );
      }

      renderResults(
        state.best
      );

      drawDailyChart(
        state.samples,
        state.best
      );

      resetSimulation();

      setStatus("WINDOW FOUND");
    } catch (error) {
      console.error(error);
      setStatus("ERROR");

      alert(
        error.message ||
        "Launch-window search failed."
      );
    } finally {
      button.disabled = false;
    }
  }
);

/* ---------- resize ---------- */

window.addEventListener(
  "resize",
  () => {
    if (
      state.samples.length &&
      state.best
    ) {
      drawDailyChart(
        state.samples,
        state.best
      );
    }

    drawTrajectory();
  }
);

/* ---------- initial state ---------- */

setCoordinates(
  state.latitude,
  state.longitude,
  4
);

drawTrajectory();