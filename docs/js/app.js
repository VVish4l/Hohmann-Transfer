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

const $ = (id) => document.getElementById(id);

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
  $("site-summary").textContent = `Launch site: ${state.latitude.toFixed(4)}°, ${state.longitude.toFixed(4)}°`;
}

function setCoordinates(latitude, longitude, zoom = null) {
  state.latitude = latitude;
  state.longitude = longitude;
  $("latitude").value = latitude.toFixed(4);
  $("longitude").value = longitude.toFixed(4);
  setMarker(latitude, longitude, zoom);
  updateSiteSummary();
}

map.on("click", (event) => {
  setCoordinates(event.latlng.lat, event.latlng.lng, null);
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

$("spaceport").addEventListener("change", (event) => {
  if (!event.target.value) return;
  const [latitude, longitude] = event.target.value.split(",").map(Number);
  setCoordinates(latitude, longitude, 8);
});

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

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

async function evaluateLaunch(date) {
  const departureMoon = await moonState(date);
  const targetRadius = departureMoon.distance - P.R_MOON + CONFIG.targetAltitudeKm;
  const transfer = P.hohmannTransfer(CONFIG.parkingAltitudeKm, targetRadius);

  const arrivalDate = new Date(date.getTime() + transfer.transferTimeSeconds * 1000);
  const arrivalMoon = await moonState(arrivalDate);

  const site = P.launchSiteInertialVector(state.latitude, state.longitude, date);
  const oppositeSite = P.scale(P.normalize(site), -1);
  const moonArrivalUnit = P.normalize(arrivalMoon.position);

  const phaseErrorRad = P.angleBetween(oppositeSite, moonArrivalUnit);
  const phaseErrorDeg = P.toDegrees(phaseErrorRad);

  let planeCross = P.cross(site, moonArrivalUnit);
  if (P.magnitude(planeCross) < 1e-9) {
    planeCross = P.cross(site, [0, 0, 1]);
  }
  const planeNormal = P.normalize(planeCross);
  const planeInclination = P.toDegrees(P.angleBetween(planeNormal, [0, 0, 1]));

  // Pick the transfer-direction tangent that is most aligned with Earth's
  // instantaneous eastward velocity. This uses the free rotation boost.
  let departureTangent = P.normalize(P.cross(planeNormal, site));
  const rotationVelocity = P.earthRotationVelocity(site);
  if (P.dot(departureTangent, rotationVelocity) < 0) {
    departureTangent = P.scale(departureTangent, -1);
  }

  const freeRotation = Math.max(0, P.dot(rotationVelocity, departureTangent));
  const idealSurfaceInjection = Math.max(0, transfer.transferVelocity - freeRotation);
  const fuelKg = P.getFuel(CONFIG.propellantMassKg, CONFIG.ispSeconds, idealSurfaceInjection);

  // Search objective: primarily phase alignment, with delta-v used as a tie breaker.
  const score = phaseErrorDeg + idealSurfaceInjection * 1e-3;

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
    score,
    site,
  };
}

async function searchWindow(startDate) {
  const results = [];
  const steps = Math.floor(CONFIG.searchDays * 24 / CONFIG.stepHours);
  const batchSize = 8;

  for (let start = 0; start <= steps; start += batchSize) {
    const jobs = [];
    for (let i = start; i < Math.min(start + batchSize, steps + 1); i++) {
      const date = new Date(startDate.getTime() + i * CONFIG.stepHours * 3600000);
      jobs.push(evaluateLaunch(date));
    }
    const batch = await Promise.all(jobs);
    results.push(...batch);
    setStatus(`SEARCH ${Math.round(100 * Math.min(steps + 1, start + batch.length) / (steps + 1))}%`);
  }

  results.sort((a, b) => a.score - b.score);
  return results;
}

function renderResults(best) {
  $("result-date").textContent = formatDate(best.date);
  $("result-time").textContent = formatTime(best.date) + " UTC";
  $("result-phase").textContent = best.phaseErrorDeg.toFixed(3);
  $("result-dv").textContent = best.idealSurfaceInjection.toFixed(3);
  $("result-transfer").textContent = (best.transfer.transferTimeSeconds / 86400).toFixed(2);
  $("result-inclination").textContent = best.planeInclination.toFixed(2);
  $("result-fuel").textContent = Math.round(best.fuelKg).toLocaleString();
}

function dailyBestSamples(samples) {
  const byDay = new Map();
  for (const sample of samples) {
    const key = sample.date.toISOString().slice(0, 10);
    const current = byDay.get(key);
    if (!current || sample.score < current.score) byDay.set(key, sample);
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

  const pad = { left: 54, right: 24, top: 22, bottom: 42 };
  const w = width - pad.left - pad.right;
  const h = height - pad.top - pad.bottom;
  const maxY = Math.max(...samples.map(s => s.phaseErrorDeg), 1);
  const minY = 0;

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
    const value = maxY - (maxY - minY) * i / 4;
    const y = pad.top + h * i / 4 + 4;
    ctx.fillText(value.toFixed(1) + "°", pad.left - 8, y);
  }

  const maxIndex = samples.length - 1;
  const xFor = i => pad.left + w * i / Math.max(1, maxIndex);
  const yFor = value => pad.top + h * (1 - clamp(value / maxY, 0, 1));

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

  const bestIndex = samples.findIndex(s => s.date.getTime() === best.date.getTime());
  if (bestIndex >= 0) {
    const bx = xFor(bestIndex);
    const by = yFor(best.phaseErrorDeg);
    ctx.fillStyle = "#b99cff";
    ctx.beginPath();
    ctx.arc(bx, by, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(185,156,255,.45)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx, pad.top + h);
    ctx.stroke();
  }

  ctx.fillStyle = "#8790a5";
  ctx.textAlign = "center";
  const labelCount = Math.min(6, samples.length);
  for (let i = 0; i < labelCount; i++) {
    const index = Math.round(i * maxIndex / Math.max(1, labelCount - 1));
    ctx.fillText(formatDate(samples[index].date), xFor(index), height - 12);
  }
}

function drawTrajectory() {
  const canvas = $("trajectory");
  const ctx = canvas.getContext("2d");
  const width = canvas.clientWidth || 1200;
  const height = Math.max(440, Math.round(width * 0.516));
  const dpr = window.devicePixelRatio || 1;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.clearRect(0, 0, width, height);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const maxRadius = Math.min(width, height) * 0.36;
  const earthRadiusPx = maxRadius * 0.08;
  const moonRadiusPx = maxRadius * 0.035;
  const moonOrbitPx = maxRadius;

  // Space background.
  ctx.fillStyle = "#02040a";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "rgba(255,255,255,.65)";
  const starCount = Math.floor(width * height / 11000);
  for (let i = 0; i < starCount; i++) {
    const x = (i * 97) % width;
    const y = (i * 53) % height;
    const r = i % 7 === 0 ? 1.3 : 0.7;
    ctx.globalAlpha = 0.25 + (i % 5) * 0.12;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  const transfer = state.best?.transfer;
  const t = transfer ? state.simulationElapsed : 0;
  const transferDuration = transfer?.transferTimeSeconds || 1;
  const ratio = clamp(t / transferDuration, 0, 1);

  const targetAngle = state.best
    ? Math.atan2(-state.best.site[1], -state.best.site[0])
    : 0;
  const moonX = cx + Math.cos(targetAngle) * moonOrbitPx;
  const moonY = cy + Math.sin(targetAngle) * moonOrbitPx;

  // Moon orbit.
  ctx.strokeStyle = "rgba(255,255,255,.10)";
  ctx.setLineDash([4, 8]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, moonOrbitPx, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Ideal transfer ellipse.
  if (transfer) {
    const scale = moonOrbitPx / transfer.r2;
    ctx.strokeStyle = "rgba(139,211,255,.28)";
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 9]);
    ctx.beginPath();
    for (let i = 0; i <= 180; i++) {
      const angle = Math.PI * i / 180;
      const r = transfer.semiMajorAxis * (1 - (1 - transfer.r1 / transfer.semiMajorAxis) ** 2) /
        (1 + (1 - transfer.r1 / transfer.semiMajorAxis) * Math.cos(angle));
      const x = cx + Math.cos(angle + targetAngle + Math.PI) * r * scale;
      const y = cy + Math.sin(angle + targetAngle + Math.PI) * r * scale;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Spacecraft position.
  let sx = cx + earthRadiusPx;
  let sy = cy;
  let distanceKm = transfer?.r1 ?? P.R_EARTH;
  if (transfer) {
    const stateAtTime = P.transferStateAtTime(transfer, t);
    const scale = moonOrbitPx / transfer.r2;
    const angle = targetAngle + Math.PI;
    const x = stateAtTime.x * scale;
    const y = stateAtTime.y * scale;
    sx = cx + x * Math.cos(angle) - y * Math.sin(angle);
    sy = cy + x * Math.sin(angle) + y * Math.cos(angle);
    distanceKm = stateAtTime.radius;
  }

  // Earth glow.
  const earthGlow = ctx.createRadialGradient(cx, cy, 0, cx, cy, earthRadiusPx * 2.8);
  earthGlow.addColorStop(0, "rgba(103,198,255,.20)");
  earthGlow.addColorStop(1, "rgba(103,198,255,0)");
  ctx.fillStyle = earthGlow;
  ctx.beginPath();
  ctx.arc(cx, cy, earthRadiusPx * 2.8, 0, Math.PI * 2);
  ctx.fill();

  const earthGradient = ctx.createRadialGradient(cx - earthRadiusPx * .35, cy - earthRadiusPx * .35, 1, cx, cy, earthRadiusPx * 1.25);
  earthGradient.addColorStop(0, "#d8f2ff");
  earthGradient.addColorStop(0.45, "#4a9ee8");
  earthGradient.addColorStop(1, "#142b6b");
  ctx.fillStyle = earthGradient;
  ctx.beginPath();
  ctx.arc(cx, cy, earthRadiusPx, 0, Math.PI * 2);
  ctx.fill();

  // Moon.
  const moonGlow = ctx.createRadialGradient(moonX, moonY, 0, moonX, moonY, moonRadiusPx * 4);
  moonGlow.addColorStop(0, "rgba(255,255,255,.13)");
  moonGlow.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = moonGlow;
  ctx.beginPath();
  ctx.arc(moonX, moonY, moonRadiusPx * 4, 0, Math.PI * 2);
  ctx.fill();

  const moonGradient = ctx.createRadialGradient(moonX - moonRadiusPx * .3, moonY - moonRadiusPx * .3, 1, moonX, moonY, moonRadiusPx * 1.4);
  moonGradient.addColorStop(0, "#ffffff");
  moonGradient.addColorStop(1, "#7a8190");
  ctx.fillStyle = moonGradient;
  ctx.beginPath();
  ctx.arc(moonX, moonY, moonRadiusPx, 0, Math.PI * 2);
  ctx.fill();

  // Spacecraft.
  ctx.fillStyle = "#f5d37b";
  ctx.shadowColor = "rgba(245,211,123,.8)";
  ctx.shadowBlur = 14;
  ctx.beginPath();
  ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;

  ctx.fillStyle = "#dce5f7";
  ctx.font = "700 12px system-ui";
  ctx.fillText("EARTH", cx + earthRadiusPx + 12, cy - 8);
  ctx.fillText("MOON", moonX + moonRadiusPx + 10, moonY - 8);
  ctx.fillText("SPACECRAFT", sx + 10, sy - 10);

  $("sim-time").textContent = `${(t / 86400).toFixed(2)} d`;
  $("sim-distance").textContent = `${Math.round(distanceKm).toLocaleString()} km`;
}

function resetSimulation() {
  state.simulationPlaying = false;
  state.simulationElapsed = 0;
  $("play-toggle").textContent = "Play";
  drawTrajectory();
}

function animationLoop(timestamp) {
  if (!state.simulationPlaying || !state.best) return;

  if (!state.simulationStart) state.simulationStart = timestamp;
  const elapsedRealSeconds = (timestamp - state.simulationStart) / 1000;
  state.simulationElapsed = (elapsedRealSeconds / 55) * state.best.transfer.transferTimeSeconds;

  if (state.simulationElapsed >= state.best.transfer.transferTimeSeconds) {
    state.simulationElapsed = state.best.transfer.transferTimeSeconds;
    state.simulationPlaying = false;
    $("play-toggle").textContent = "Play";
  }

  drawTrajectory();
  state.animationId = requestAnimationFrame(animationLoop);
}

$("play-toggle").addEventListener("click", () => {
  if (!state.best) return;
  state.simulationPlaying = !state.simulationPlaying;
  $("play-toggle").textContent = state.simulationPlaying ? "Pause" : "Play";
  if (state.simulationPlaying) {
    state.simulationStart = performance.now() - (state.simulationElapsed / state.best.transfer.transferTimeSeconds) * 55 * 1000;
    cancelAnimationFrame(state.animationId);
    state.animationId = requestAnimationFrame(animationLoop);
  }
});

$("reset-sim").addEventListener("click", resetSimulation);

$("find-window").addEventListener("click", async () => {
  const button = $("find-window");
  button.disabled = true;
  setStatus("LOADING EPHEMERIS");

  try {
    const { latitude, longitude } = readCoordinates();
    state.latitude = latitude;
    state.longitude = longitude;
    updateSiteSummary();

    const start = new Date();
    const candidates = await searchWindow(start);
    state.samples = candidates;
    state.best = candidates[0];

    if (!state.best) throw new Error("No launch-window candidate was found.");

    renderResults(state.best);
    drawDailyChart(state.samples, state.best);
    resetSimulation();
    setStatus("WINDOW FOUND");
  } catch (error) {
    console.error(error);
    setStatus("ERROR");
    alert(error.message || "Launch-window search failed.");
  } finally {
    button.disabled = false;
  }
});

window.addEventListener("resize", () => {
  if (state.samples.length && state.best) drawDailyChart(state.samples, state.best);
  drawTrajectory();
});

setCoordinates(state.latitude, state.longitude, 4);
drawTrajectory();
