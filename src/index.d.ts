import type { CustomLayerInterface, Map as MapLibreMap } from "maplibre-gl";
import type { Group, PerspectiveCamera, Scene } from "three";
import type { SplatMesh } from "@sparkjsdev/spark";

export interface WebODMClientOptions {
  /** A WebODM JWT, from /api/token-auth/. */
  token?: string | null;
  /** fetch credentials mode; "include" uses the browser's WebODM session (same origin). */
  credentials?: RequestCredentials;
  /** Refresh the JWT this often, in minutes (0 turns it off). Default 60. */
  refreshMinutes?: number;
}

export interface WebODMGeoreference {
  project: number | string;
  task: string;
  /** proj4 definition of the task's coordinate system. */
  crs: string;
  /** The task's local origin in that CRS (WebODM's odm_georeferencing/coords.txt). */
  offset: [number, number];
  longitude: number;
  latitude: number;
  /** Grid convergence at the origin, radians. */
  convergence: number;
  /** Point scale factor of the CRS at the origin. */
  scale: number;
  /** Height of the ground in the task's heights; null until measured. */
  groundHeight: number | null;
  /** [west, south, east, north] */
  extent: [number, number, number, number] | null;
  splats: string | null;
  orthophotoTiles: string | null;
  orthophotoTileJSON: string | null;
}

export class WebODMClient {
  constructor(url?: string, options?: WebODMClientOptions);
  static login(url: string, username: string, password: string, options?: WebODMClientOptions): Promise<WebODMClient>;
  url: string;
  token: string | null;
  login(username: string, password: string): Promise<string>;
  refresh(): Promise<string | null>;
  onTokenChange(fn: (token: string) => void): () => void;
  dispose(): void;
  authUrl(path: string): string;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  json<T = any>(path: string): Promise<T>;
  text(path: string): Promise<string>;
  projects(): Promise<any[]>;
  tasks(project: number | string): Promise<any[]>;
  task(project: number | string, task: string): Promise<any>;
  georeference(project: number | string, task: string): Promise<WebODMGeoreference>;
}

export type HeightMode = "ground" | "absolute";

export interface WebODMSplatLayerOptions {
  client?: WebODMClient;
  url?: string;
  token?: string;
  project: number | string;
  task: string;
  id?: string;
  /** "ground" (default) puts the survey's ground at the map's zero height; "absolute" keeps WebODM's heights. */
  heightMode?: HeightMode;
  /** Metres added to the height, e.g. to sit on a terrain. */
  heightOffset?: number;
  /** Skip the lookup when you already have it. */
  georeference?: WebODMGeoreference | null;
  /** Extra options for Spark's SplatMesh. */
  splatOptions?: Record<string, unknown>;
  rendererOptions?: Record<string, unknown>;
  onLoad?: (georeference: WebODMGeoreference, layer: WebODMSplatLayer) => void;
  onError?: (error: Error) => void;
}

export class WebODMSplatLayer implements CustomLayerInterface {
  constructor(options: WebODMSplatLayerOptions);
  id: string;
  type: "custom";
  renderingMode: "3d";
  client: WebODMClient;
  georef: WebODMGeoreference | null;
  splats: SplatMesh | null;
  scene: Scene;
  camera: PerspectiveCamera;
  model: Group;
  /** Resolves with the georeference once the splats start streaming. */
  ready: Promise<WebODMGeoreference>;
  visible: boolean;
  setHeight(mode?: HeightMode, offset?: number): void;
  bounds(): [number, number, number, number] | null;
  flyTo(options?: Record<string, unknown>): Promise<void>;
  onAdd(map: MapLibreMap, gl: WebGLRenderingContext | WebGL2RenderingContext): void;
  onRemove(map: MapLibreMap): void;
  render(): void;
}

export interface OrthophotoOptions {
  client?: WebODMClient;
  url?: string;
  token?: string;
  project: number | string;
  task: string;
  id?: string;
  beforeId?: string;
  paint?: Record<string, unknown>;
}

export function addWebODMOrthophoto(map: MapLibreMap, options: OrthophotoOptions):
  Promise<{ id: string; bounds?: [number, number, number, number]; remove(): void }>;
