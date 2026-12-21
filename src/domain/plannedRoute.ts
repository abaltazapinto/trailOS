export type RouteCoordinate = [longitude: number, latitude: number];

export interface PlannedRouteSummary {
  id: string;
  name: string;
  fileName: string;
}

export interface PlannedRoute extends PlannedRouteSummary {
  attribution: string[];
  /** Each track segment or GPX route is a separate ordered line. */
  segments: RouteCoordinate[][];
}
