# maplibre-gl-webodm-splat

Show the Gaussian splats of a [WebODM](https://github.com/OpenDroneMap/WebODM) task on a
[MapLibre GL JS](https://maplibre.org/) map, in the right place on Earth, streamed straight from
the WebODM server.

- **Signs in to WebODM** with a username and password (JWT) and refreshes the token. It also
  works with an existing token, or with the browser's WebODM session on the same origin.
- **Streams the splats**. WebODM stores them as `assets/splats/model.rad`, a level-of-detail
  paged format. [Spark 2](https://sparkjs.dev) fetches only the parts the view needs, with HTTP
  range requests, so even a survey of several million splats starts drawing at once.
- **Georeferences them from the task itself.** The coordinate system comes from `proj.txt` (or
  the task's EPSG code) and the local origin from `coords.txt`. The library corrects for UTM
  grid convergence and scale factor at the site, so the splats line up with the task's
  orthophoto and with the base map.
- **Draws with a real perspective camera that follows MapLibre's.** Splat renderers size and
  sort every splat from the camera's position and focal length, so they can't be drawn with the
  single combined matrix most three.js-on-MapLibre bridges use. Drawn that way, splats turn into
  huge blurred blobs.
- **Adds the task's orthophoto** as a raster layer from WebODM's own tile server, if you want it.

Any WebODM task with splats works, however they were made: a splatting plugin such as
webodm-splatme (OpenSplat), or the PERF-GS node and plugin, which trains splats from the task's
alignment in about a minute on a recent GPU. When the PERF-GS plugin is installed, the library
also uses the ground height it stores.

## Install

```sh
npm install maplibre-gl-webodm-splat maplibre-gl three @sparkjsdev/spark
```

Or straight from a CDN with an import map, with no build step:

```html
<script type="importmap">
{
  "imports": {
    "maplibre-gl": "https://esm.sh/maplibre-gl@5",
    "three": "https://esm.sh/three@0.180.0",
    "three/": "https://esm.sh/three@0.180.0/",
    "@sparkjsdev/spark": "https://esm.sh/@sparkjsdev/spark@2.4.0?external=three",
    "proj4": "https://esm.sh/proj4@2.19.10",
    "maplibre-gl-webodm-splat": "https://cdn.jsdelivr.net/gh/MiroRavaProj/maplibre-gl-webodm-splat@v0.1.1/src/index.js"
  }
}
</script>
```

Load only one copy of three.js: Spark must use the same one as this library. That's why the import
map gives Spark `?external=three`.

## Use

```js
import maplibregl from "maplibre-gl";
import { WebODMClient, WebODMSplatLayer, addWebODMOrthophoto } from "maplibre-gl-webodm-splat";

const map = new maplibregl.Map({ container: "map", style: "https://demotiles.maplibre.org/style.json",
                                 maxPitch: 85, maxZoom: 24 });
await map.once("load");

const client = await WebODMClient.login("https://webodm.example.com", username, password);

// Optional: the task's orthophoto under the splats.
await addWebODMOrthophoto(map, { client, project: 12, task: "8c1d…" });

const splats = new WebODMSplatLayer({ client, project: 12, task: "8c1d…" });
map.addLayer(splats);
splats.flyTo();
```

To find the tasks:

```js
const projects = await client.projects();
const tasks = await client.tasks(projects[0].id);
const withSplats = tasks.filter(t => t.available_assets.includes("splats.rad"));
```

### Other ways to authenticate

```js
new WebODMClient("https://webodm.example.com", { token: jwt });       // a token you already have
new WebODMClient(location.origin, { credentials: "include" });        // page served by WebODM itself
new WebODMSplatLayer({ url: "https://webodm.example.com", token: jwt, project, task });
```

The token goes into the URL (`?jwt=`) of the splat and tile requests, as WebODM expects for
assets. It's refreshed every hour by default (`refreshMinutes`). Orthophoto layers pick up the new
token automatically.

### Heights

WebODM keeps the heights of the GPS, so the ground of a survey is rarely at 0 m. The default
`heightMode: "ground"` lowers the splats so the survey's ground sits on the map's surface. The
ground height comes from the PERF-GS plugin when it's installed. Otherwise it's measured from the
first splats that stream in, as their median height.

```js
splats.setHeight("ground", 0.5);   // half a metre higher
splats.setHeight("absolute");      // WebODM's own heights, e.g. over a MapLibre terrain in the same datum
```

## API

### `WebODMClient`

| | |
|---|---|
| `new WebODMClient(url, { token, credentials, refreshMinutes })` | a connection to a WebODM instance |
| `WebODMClient.login(url, username, password, options)` | signs in and returns a client |
| `client.login(username, password)` / `client.refresh()` | gets or refreshes the JWT |
| `client.onTokenChange(fn)` | called with each new token; returns an unsubscribe function |
| `client.projects()`, `client.tasks(project)`, `client.task(project, task)` | WebODM's API |
| `client.georeference(project, task)` | where the task's splats sit: CRS, origin, convergence, scale, ground height, asset URLs |
| `client.authUrl(path)` / `client.fetch(path)` / `client.json(path)` | authenticated requests |

### `WebODMSplatLayer` (a MapLibre custom layer)

| option | default | |
|---|---|---|
| `client` or `url` + `token` | | the WebODM connection |
| `project`, `task` | | the task to show |
| `id` | `"webodm-splats"` | layer id |
| `heightMode` | `"ground"` | `"ground"` or `"absolute"` |
| `heightOffset` | `0` | metres |
| `georeference` | | skip the lookup when you already have it |
| `splatOptions` | `{}` | passed to Spark's `SplatMesh` |
| `rendererOptions` | `{}` | passed to Spark's `SparkRenderer`. `pagedExtSplats` is on by default: WebODM splats keep absolute heights, which 16-bit positions would round to 25 cm steps |
| `onLoad(georeference, layer)`, `onError(error)` | | |

`layer.ready` (a promise), `layer.visible`, `layer.setHeight(mode, offset)`, `layer.flyTo(options)`,
`layer.bounds()`, `layer.splats` (the Spark `SplatMesh`).

### `addWebODMOrthophoto(map, { client, project, task, id, beforeId, paint })`

Adds the orthophoto as a raster layer and returns `{ id, bounds, remove() }`.

## Example

[`examples/index.html`](examples/index.html) shows a sign-in form, then a project and task picker.
Serve the repository with any static server that sends `.js` as JavaScript, then open
`/examples/`. You can also pass `?webodm=https://host&jwt=<token>&project=<id>` to skip the form.

## Requirements and notes

- A WebODM version with splat support (4.x), and tasks that have `splats.rad`. WebODM converts
  uploaded PLY splats to `.rad` with its splat tools.
- MapLibre GL JS 5, three.js r178 or newer, Spark 2.4 or newer.
- WebODM must allow your page's origin. Its default CORS settings allow any origin.
- Pages served over HTTPS can only reach a WebODM served over HTTPS (or `localhost`).
- The layer uses a few of MapLibre's internal camera values when they exist (`transform.fov`,
  `getCameraLngLat`, `getCameraAltitude`). If they're missing, it computes the camera from the
  public center, zoom, pitch and bearing.

## License

MIT
