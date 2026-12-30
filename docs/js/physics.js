// ------------------------------------------------------------
// Core orbital / launch physics
// Units: km, s, kg
// ------------------------------------------------------------

export const MU_EARTH = 398600.4418; // km^3 / s^2
export const MU_MOON = 4902.8;       // km^3 / s^2
export const G0 = 0.00981;           // km / s^2
export const R_EARTH = 6371.0;       // km
export const R_MOON = 1737.1;       // km
export const EARTH_ROTATION_PERIOD = 86164.0905; // s

export function magnitude(v) {
  return Math.hypot(v[0], v[1], v[2]);
}

export function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function normalize(v) {
  const m = magnitude(v);
  if (m === 0) throw new Error("Cannot normalize a zero vector.");
  return [v[0] / m, v[1] / m, v[2] / m];
}

export function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale(v, s) {
  return [v[0] * s, v[1] * s, v[2] * s];
}

export function angleBetween(a, b) {
  const denominator = magnitude(a) * magnitude(b);
  if (denominator === 0) throw new Error("Cannot calculate angle with a zero vector.");
  const cosine = Math.max(-1, Math.min(1, dot(a, b) / denominator));
  return Math.acos(cosine);
}

export function visViva(mu, r, a) {
  return Math.sqrt(mu * (2 / r - 1 / a));
}

export function circularVelocity(mu, r) {
  return Math.sqrt(mu / r);
}

export function getDeltaV(v1, v2) {
  return Math.abs(v2 - v1);
}

export function getFuel(mass, isp, deltaV) {
  if (mass <= 0 || isp <= 0 || deltaV < 0) {
    throw new Error("Mass and Isp must be positive, and delta-v cannot be negative.");
  }
  const massRatio = Math.exp(deltaV / (isp * G0));
  return mass * (massRatio - 1);
}

export function toRadians(degrees) {
  return degrees * Math.PI / 180;
}

export function toDegrees(radians) {
  return radians * 180 / Math.PI;
}

export function latLonToVector(latitudeDeg, longitudeDeg, radius = R_EARTH) {
  const lat = toRadians(latitudeDeg);
  const lon = toRadians(longitudeDeg);

  return [
    radius * Math.cos(lat) * Math.cos(lon),
    radius * Math.cos(lat) * Math.sin(lon),
    radius * Math.sin(lat),
  ];
}

export function greenwichSiderealAngle(date) {
  const julianDate = date.getTime() / 86400000 + 2440587.5;
  const T = (julianDate - 2451545.0) / 36525.0;

  const degrees =
    280.46061837 +
    360.98564736629 * (julianDate - 2451545.0) +
    0.000387933 * T * T -
    (T * T * T) / 38710000;

  const wrapped = ((degrees % 360) + 360) % 360;
  return toRadians(wrapped);
}

export function rotateEarthFixedToInertial(vector, date) {
  const theta = greenwichSiderealAngle(date);
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);

  return [
    vector[0] * cos - vector[1] * sin,
    vector[0] * sin + vector[1] * cos,
    vector[2],
  ];
}

export function launchSiteInertialVector(latitudeDeg, longitudeDeg, date) {
  return rotateEarthFixedToInertial(
    latLonToVector(latitudeDeg, longitudeDeg),
    date
  );
}

export function earthRotationVelocity(positionVector) {
  const omega = 2 * Math.PI / EARTH_ROTATION_PERIOD;
  return [-omega * positionVector[1], omega * positionVector[0], 0];
}

export function earthRotationSpeed(latitudeDeg) {
  const omega = 2 * Math.PI / EARTH_ROTATION_PERIOD;
  return omega * R_EARTH * Math.cos(toRadians(latitudeDeg));
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function hohmannTransfer(parkingAltitude, targetRadius) {
  const r1 = R_EARTH + parkingAltitude;
  const r2 = targetRadius;

  if (r2 <= r1) throw new Error("Target radius must be outside the parking orbit.");

  const semiMajorAxis = (r1 + r2) / 2;
  const parkingVelocity = circularVelocity(MU_EARTH, r1);
  const transferVelocity = visViva(MU_EARTH, r1, semiMajorAxis);
  const departureBurn = transferVelocity - parkingVelocity;
  const transferTimeSeconds = Math.PI * Math.sqrt(semiMajorAxis ** 3 / MU_EARTH);

  return {
    r1,
    r2,
    semiMajorAxis,
    parkingVelocity,
    transferVelocity,
    departureBurn,
    transferTimeSeconds,
  };
}

function solveKeplerEquation(meanAnomaly, eccentricity) {
  let E = meanAnomaly;
  for (let i = 0; i < 12; i++) {
    const f = E - eccentricity * Math.sin(E) - meanAnomaly;
    const fp = 1 - eccentricity * Math.cos(E);
    const step = f / fp;
    E -= step;
    if (Math.abs(step) < 1e-10) break;
  }
  return E;
}

export function transferStateAtTime(transfer, elapsedSeconds) {
  const clamped = clamp(elapsedSeconds, 0, transfer.transferTimeSeconds);
  const n = Math.sqrt(MU_EARTH / transfer.semiMajorAxis ** 3);
  const meanAnomaly = clamp(n * clamped, 0, Math.PI);

  // Kepler's equation gives the correct position along the ellipse in time.
  const a = transfer.semiMajorAxis;
  const e = 1 - transfer.r1 / a;
  const eccentricAnomaly = solveKeplerEquation(meanAnomaly, e);
  const x = a * (Math.cos(eccentricAnomaly) - e);
  const y = a * Math.sqrt(1 - e * e) * Math.sin(eccentricAnomaly);
  const radius = Math.hypot(x, y);
  const trueAnomaly = Math.atan2(y, x);

  return { x, y, radius, trueAnomaly };
}
