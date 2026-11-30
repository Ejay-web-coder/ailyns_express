// Ailyn's Express delivers only within the municipality of Mamburao, Occidental Mindoro. Pins on the
// map (the customer's drop-off and the store) must fall inside its boundary.

import type { LatLng } from "./geo";

/**
 * Mamburao's municipal boundary as [lat, lng] points, from OpenStreetMap (relation 6517240),
 * simplified to about 100 m. The western edge follows the municipal waters out at sea.
 */
export const MAMBURAO_BOUNDARY: [number, number][] = [
  [13.189, 120.3891], [13.1673, 120.3972], [13.1486, 120.408], [13.1281, 120.4255], [13.1136, 120.4432],
  [13.1026, 120.462], [13.0963, 120.4771], [13.0894, 120.5056], [13.0881, 120.5301], [13.0785, 120.5463],
  [13.0724, 120.5602], [13.0965, 120.6151], [13.1329, 120.6826], [13.1386, 120.6886], [13.1395, 120.6907],
  [13.1366, 120.6952], [13.1368, 120.6976], [13.1425, 120.7114], [13.1495, 120.7176], [13.1507, 120.7213],
  [13.1602, 120.7248], [13.1645, 120.7346], [13.1845, 120.7411], [13.1878, 120.7489], [13.1945, 120.7499],
  [13.1996, 120.7563], [13.2049, 120.7555], [13.215, 120.7699], [13.2245, 120.7741], [13.2319, 120.7707],
  [13.2408, 120.7693], [13.2469, 120.7731], [13.2418, 120.7808], [13.2423, 120.7861], [13.2462, 120.7937],
  [13.2564, 120.7989], [13.2698, 120.8141], [13.2762, 120.8103], [13.3097, 120.7455], [13.3161, 120.7387],
  [13.3157, 120.7331], [13.3128, 120.7321], [13.3144, 120.7272], [13.3107, 120.7208], [13.3149, 120.7196],
  [13.3153, 120.7156], [13.3137, 120.7125], [13.32, 120.7069], [13.3188, 120.7031], [13.3243, 120.7007],
  [13.323, 120.6953], [13.3257, 120.6927], [13.3283, 120.6848], [13.3253, 120.6786], [13.3189, 120.6782],
  [13.3214, 120.6737], [13.3195, 120.67], [13.3153, 120.6712], [13.3121, 120.668], [13.2766, 120.652],
  [13.294, 120.6004], [13.2786, 120.574], [13.2587, 120.5465], [13.2549, 120.5447], [13.2564, 120.5419],
  [13.2501, 120.5345], [13.2508, 120.5301], [13.2468, 120.5125], [13.2434, 120.5054], [13.2374, 120.4985],
  [13.2232, 120.4622],
];

/** The box around the boundary: [[south, west], [north, east]]. */
export const MAMBURAO_BOX: [[number, number], [number, number]] = [
  [Math.min(...MAMBURAO_BOUNDARY.map((p) => p[0])), Math.min(...MAMBURAO_BOUNDARY.map((p) => p[1]))],
  [Math.max(...MAMBURAO_BOUNDARY.map((p) => p[0])), Math.max(...MAMBURAO_BOUNDARY.map((p) => p[1]))],
];

/** True when the point is inside Mamburao (ray casting on the boundary). */
export function inMamburao(point: LatLng): boolean {
  const { lat: y, lng: x } = point;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  let inside = false;
  const ring = MAMBURAO_BOUNDARY;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [yi, xi] = ring[i];
    const [yj, xj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export const OUTSIDE_MAMBURAO =
  "That spot is outside Mamburao. We only deliver within Mamburao, Occidental Mindoro, so the pin has to be inside the outlined area.";
