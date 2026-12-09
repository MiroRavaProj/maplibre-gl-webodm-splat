import * as THREE from "three";
import { SparkRenderer, SplatMesh } from "@sparkjsdev/spark";
import proj4 from "proj4";

const EARTH_CIRCUMFERENCE = 40075016.686;
const WGS84_A = 6378137;
const WGS84_E2 = 0.00669437999014;
const DEFAULT_FOV = 36.86989764584402;

/** A connection to a WebODM instance: JWT sign-in, token refresh and authenticated URLs. */
export class WebODMClient {
  constructor(url, { token = null, credentials = "omit", refreshMinutes = 60 } = {}) {
    this.url = String(url || globalThis.location?.origin || "").replace(/\/$/, "");
    this.token = token;
    this.credentials = credentials;
    this.refreshMinutes = refreshMinutes;
    this.listeners = new Set();
    this._timer = null;
    if (token) this._schedule();
  }

  static async login(url, username, password, options = {}) {
    const client = new WebODMClient(url, options);
    await client.login(username, password);
    return client;
  }

  async login(username, password) {
    const r = await fetch(this.url + "/api/token-auth/", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (!r.ok) throw new Error(`WebODM sign-in failed (${r.status})`);
    this._setToken((await r.json()).token);
    return this.token;
  }

  async refresh() {
    if (!this.token) return null;
    const r = await fetch(this.url + "/api/token-auth/refresh/", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: this.token }),
    });
    if (!r.ok) throw new Error(`WebODM token refresh failed (${r.status})`);
    this._setToken((await r.json()).token);
    return this.token;
  }

  onTokenChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  dispose() {
    clearTimeout(this._timer);
    this.listeners.clear();
  }

  /** Absolute URL for a WebODM path, with ?jwt= when signed in with a token. */
  authUrl(path) {
    const full = /^https?:/.test(path) ? path : this.url + path;
    if (!this.token) return full;
    return full + (full.includes("?") ? "&" : "?") + "jwt=" + encodeURIComponent(this.token);
  }

  async fetch(path, init = {}) {
    const headers = new Headers(init.headers || {});
    if (this.token) headers.set("Authorization", "JWT " + this.token);
    return fetch(/^https?:/.test(path) ? path : this.url + path,
                 { credentials: this.credentials, ...init, headers });
  }

  async json(path) {
    const r = await this.fetch(path);
    if (!r.ok) throw new Error(`WebODM ${path}: HTTP ${r.status}`);
    return r.json();
  }

  async text(path) {
    const r = await this.fetch(path);
    if (!r.ok) throw new Error(`WebODM ${path}: HTTP ${r.status}`);
    return r.text();
  }

  projects() {
    return this.json("/api/projects/?ordering=-created_at");
  }

  tasks(project) {
    return this.json(`/api/projects/${project}/tasks/?ordering=-created_at`);
  }

  task(project, task) {
    return this.json(`/api/projects/${project}/tasks/${task}/`);
  }

  /** Where a task's splats sit on Earth, read from the task's own georeferencing files. */
  async georeference(project, task) {
    const base = `/api/projects/${project}/tasks/${task}`;
    const info = await this.task(project, task);
    const coords = (await this.text(`${base}/assets/odm_georeferencing/coords.txt`)).split(/\r?\n/);
    const offset = coords[1].trim().split(/\s+/).map(Number);
    let crs = null;
    try { crs = (await this.text(`${base}/assets/odm_georeferencing/proj.txt`)).trim(); } catch { /* older tasks */ }
    if (!crs) crs = epsgToProj4(info.epsg);
    if (!crs) throw new Error("This task has no usable coordinate system (proj.txt or a UTM EPSG code)");

    const [longitude, latitude] = proj4(crs, "EPSG:4326", offset);
    const { convergence, scale } = gridDistortion(crs, longitude, latitude);
    const assets = info.available_assets || [];
    let groundHeight = null;
    try {
      const extra = await this.json(`/api/plugins/perfgs/projects/${project}/tasks/${task}/georef`);
      groundHeight = extra.ground_z ?? null;
    } catch { /* the PERF-GS plugin is optional */ }
    return {
      project, task, crs, offset, longitude, latitude, convergence, scale, groundHeight,
      extent: info.extent || null,
      splats: assets.includes("splats.rad") ? `${base}/assets/splats/model.rad` : null,
      orthophotoTiles: assets.includes("orthophoto.tif") ? `${base}/orthophoto/tiles/{z}/{x}/{y}.png` : null,
      orthophotoTileJSON: assets.includes("orthophoto.tif") ? `${base}/orthophoto/tiles.json` : null,
    };
  }

  _setToken(token) {
    this.token = token;
    this._schedule();
    for (const fn of this.listeners) fn(token);
  }

  _schedule() {
    clearTimeout(this._timer);
    if (this.refreshMinutes > 0 && this.token) {
      this._timer = setTimeout(() => this.refresh().catch(() => {}), this.refreshMinutes * 60000);
    }
  }
}

function epsgToProj4(epsg) {
  const code = Number(epsg);
  if (code > 32600 && code <= 32660) return `+proj=utm +zone=${code - 32600} +datum=WGS84 +units=m +no_defs`;
  if (code > 32700 && code <= 32760) return `+proj=utm +zone=${code - 32700} +south +datum=WGS84 +units=m +no_defs`;
  return null;
}

/** Grid convergence (radians, true north -> grid north) and point scale factor at a spot. */
function gridDistortion(crs, longitude, latitude) {
  const d = 1e-4;
  const a = proj4("EPSG:4326", crs, [longitude, latitude]);
  const b = proj4("EPSG:4326", crs, [longitude, latitude + d]);
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const phi = latitude * Math.PI / 180;
  const meridianRadius = WGS84_A * (1 - WGS84_E2) / Math.pow(1 - WGS84_E2 * Math.sin(phi) ** 2, 1.5);
  return { convergence: Math.atan2(dx, dy), scale: Math.hypot(dx, dy) / (meridianRadius * d * Math.PI / 180) };
}

function mercator(lng, lat) {
  return [(lng + 180) / 360, (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))) / 360];
}

function metresPerMercatorUnit(lat) {
  return EARTH_CIRCUMFERENCE * Math.cos(lat * Math.PI / 180);
}

function medianHeight(splats) {
  const z = [];
  const step = Math.max(1, Math.floor((splats.numSplats || 1) / 50000));
  splats.forEachSplat((i, center) => { if (i % step === 0) z.push(center.z); });
  if (z.length < 200) return null;
  z.sort((a, b) => a - b);
  return z[z.length >> 1];
}

const renderers = new WeakMap();

function sharedRenderer(map, gl) {
  let entry = renderers.get(map);
  if (!entry) {
    const renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    renderer.autoClear = false;
    entry = { renderer, users: 0 };
    renderers.set(map, entry);
  }
  entry.users++;
  return entry.renderer;
}

function releaseRenderer(map) {
  const entry = renderers.get(map);
  if (entry && --entry.users <= 0) {
    entry.renderer.dispose();
    renderers.delete(map);
  }
}

/** Where MapLibre's camera is, in metres east/north/up of a point on the ellipsoid. */
function cameraPose(map, originMerc, unit) {
  const t = map.transform;
  const canvas = map.getCanvas();
  const fov = t?.fov ?? DEFAULT_FOV;
  let lng, lat, alt;
  if (t?.getCameraLngLat && t?.getCameraAltitude) {
    ({ lng, lat } = t.getCameraLngLat());
    alt = t.getCameraAltitude();
  } else {
    const c = map.getCenter();
    const pitch = map.getPitch() * Math.PI / 180, bearing = map.getBearing() * Math.PI / 180;
    const mpp = metresPerMercatorUnit(c.lat) / (512 * 2 ** map.getZoom());
    const distance = (canvas.clientHeight / 2) / Math.tan(fov * Math.PI / 360) * mpp;
    const back = distance * Math.sin(pitch);
    const centre = mercator(c.lng, c.lat);
    const m = metresPerMercatorUnit(c.lat);
    const cx = centre[0] - back * Math.sin(bearing) / m, cy = centre[1] + back * Math.cos(bearing) / m;
    lng = cx * 360 - 180;
    lat = (360 / Math.PI) * Math.atan(Math.exp((180 - cy * 360) * Math.PI / 180)) - 90;
    alt = distance * Math.cos(pitch) + (map.transform?.elevation || 0);
  }
  const [x, y] = mercator(lng, lat);
  const c = map.getCenter();
  const [tx, ty] = mercator(c.lng, c.lat);
  return {
    fov, aspect: canvas.width / canvas.height,
    eye: new THREE.Vector3((x - originMerc[0]) * unit, (originMerc[1] - y) * unit, alt),
    target: new THREE.Vector3((tx - originMerc[0]) * unit, (originMerc[1] - ty) * unit, map.transform?.elevation || 0),
    bearing: map.getBearing() * Math.PI / 180,
  };
}

/**
 * A MapLibre custom layer that streams a WebODM task's Gaussian splats (assets/splats/model.rad)
 * and draws them in place on the map.
 */
export class WebODMSplatLayer {
  constructor({ client, url, token, project, task, id = "webodm-splats", heightMode = "ground",
                heightOffset = 0, georeference = null, splatOptions = {}, rendererOptions = {}, onLoad, onError } = {}) {
    if (!project || !task) throw new Error("WebODMSplatLayer needs a project id and a task id");
    this.id = id;
    this.type = "custom";
    this.renderingMode = "3d";
    this.client = client || new WebODMClient(url, { token });
    this.project = project;
    this.task = task;
    this.heightMode = heightMode;
    this.heightOffset = heightOffset;
    this.georef = georeference;
    this.splatOptions = splatOptions;
    this.rendererOptions = rendererOptions;
    this.onLoad = onLoad;
    this.onError = onError;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera();
    this.camera.up.set(0, 0, 1);
    this.model = new THREE.Group();
    this.scene.add(this.model);
    this.splats = null;
    this.ready = new Promise((resolve, reject) => { this._resolve = resolve; this._reject = reject; });
    this.ready.catch(() => {});
    this._visible = true;
  }

  get visible() { return this._visible; }

  set visible(v) {
    this._visible = !!v;
    if (this.splats) this.splats.visible = this._visible;
    this.map?.triggerRepaint();
  }

  onAdd(map, gl) {
    this.map = map;
    this.renderer = sharedRenderer(map, gl);
    this.scene.add(new SparkRenderer({ renderer: this.renderer, pagedExtSplats: true, ...this.rendererOptions }));
    this._load().catch((e) => { this._reject(e); if (this.onError) this.onError(e); else console.error(e); });
  }

  onRemove(map) {
    this.splats?.dispose?.();
    this.model.clear();
    releaseRenderer(map);
    this.map = null;
  }

  async _load() {
    const g = this.georef || await this.client.georeference(this.project, this.task);
    this.georef = g;
    if (!g.splats) throw new Error("This WebODM task has no splats (assets/splats/model.rad)");
    this.originMerc = mercator(g.longitude, g.latitude);
    this.unit = metresPerMercatorUnit(g.latitude);
    this.model.rotation.z = g.convergence;
    this.model.scale.setScalar(1 / g.scale);
    this.setHeight(this.heightMode, this.heightOffset);
    this.splats = new SplatMesh({ url: this.client.authUrl(g.splats), paged: true, ...this.splatOptions });
    this.splats.visible = this._visible;
    this.model.add(this.splats);
    await this.splats.initialized;
    if (g.groundHeight == null && this.heightMode !== "absolute") {
      this.splats.opacity = 0;
      await this._measureGround(g);
    }
    this.map?.triggerRepaint();
    this._resolve(g);
    this.onLoad?.(g, this);
  }

  async _measureGround(g) {
    for (let i = 0; i < 600 && g.groundHeight == null; i++) {
      await new Promise((r) => setTimeout(r, 100));
      g.groundHeight = medianHeight(this.splats);
    }
    if (g.groundHeight == null) g.groundHeight = 0;
    this.splats.opacity = 1;
    this.setHeight(this.heightMode, this.heightOffset);
  }

  /** "ground": the survey's ground sits at the map's zero height; "absolute": WebODM heights as-is. */
  setHeight(mode = "ground", offset = 0) {
    this.heightMode = mode;
    this.heightOffset = offset;
    if (this.georef) {
      if (mode !== "absolute" && this.georef.groundHeight == null) return;
      this.model.position.z = (mode === "absolute" ? 0 : -this.georef.groundHeight) + offset;
    }
    this.map?.triggerRepaint();
  }

  /** The task's footprint as [west, south, east, north], once loaded. */
  bounds() {
    return this.georef?.extent || null;
  }

  async flyTo(options = {}) {
    const g = await this.ready;
    if (g.extent) this.map.fitBounds([[g.extent[0], g.extent[1]], [g.extent[2], g.extent[3]]], { pitch: 55, padding: 40, ...options });
    else this.map.flyTo({ center: [g.longitude, g.latitude], zoom: 18.5, pitch: 55, ...options });
  }

  render() {
    if (!this.splats || !this._visible) return;
    const pose = cameraPose(this.map, this.originMerc, this.unit);
    const cam = this.camera;
    cam.position.copy(pose.eye);
    cam.up.set(Math.sin(pose.bearing), Math.cos(pose.bearing), 0);
    cam.lookAt(pose.target);
    cam.fov = pose.fov;
    cam.aspect = pose.aspect;
    const height = Math.max(1, Math.abs(pose.eye.z - this.model.position.z));
    cam.near = Math.max(0.05, height * 0.002);
    cam.far = Math.max(5000, height * 50);
    cam.updateProjectionMatrix();
    this.renderer.resetState();
    this.renderer.render(this.scene, cam);
    this.map.triggerRepaint();
  }
}

/** Adds a WebODM task's orthophoto as a raster layer, streamed from WebODM's own tile server. */
export async function addWebODMOrthophoto(map, { client, url, token, project, task, id = "webodm-orthophoto",
                                                  beforeId, paint = {} } = {}) {
  client = client || new WebODMClient(url, { token });
  const base = `/api/projects/${project}/tasks/${task}/orthophoto`;
  const tj = await client.json(`${base}/tiles.json`).catch(() => ({}));
  map.addSource(id, {
    type: "raster", tileSize: 256, minzoom: tj.minzoom ?? 0, maxzoom: tj.maxzoom ?? 22,
    bounds: tj.bounds, tiles: [client.authUrl(`${base}/tiles/{z}/{x}/{y}.png`)],
  });
  map.addLayer({ id, type: "raster", source: id, paint }, beforeId);
  const stop = client.onTokenChange(() => map.getSource(id)?.setTiles?.([client.authUrl(`${base}/tiles/{z}/{x}/{y}.png`)]));
  return { id, bounds: tj.bounds, remove: () => { stop(); map.removeLayer(id); map.removeSource(id); } };
}
