export const CONTRACT_VERSION = "1.0.0" as const;
export const CHAT_RESPONSE_CONTRACT_VERSION = "1.1.0" as const;

export type ContractVersion =
  | typeof CONTRACT_VERSION
  | typeof CHAT_RESPONSE_CONTRACT_VERSION;
export type RetrievalStatus = "full" | "partial" | "unavailable";
export type SourceType = "synthetic" | "official" | "computed";
export type TrackingState = "tracked" | "limited" | "lost" | "uninitialized";
export type DestinationCategory =
  | "gate"
  | "pharmacy"
  | "restroom"
  | "help-desk"
  | "security"
  | "baggage"
  | "cafe"
  | "other";

export interface SourceMetadata {
  id: string;
  type: SourceType;
  label: string;
  url?: string;
  synthetic: boolean;
  retrievedAt: string | null;
  updatedAt: string | null;
  checkedDate?: string;
  publishedDate?: string;
  retrievalStatus?: RetrievalStatus;
  notes?: string;
}

export interface MetricCoordinate {
  x: number;
  z: number;
}

export interface MapCoordinateSystem {
  handedness: "right";
  upAxis: "y";
  xAxis: "east/right";
  zAxis: "south/back";
}

export interface MapNode extends MetricCoordinate {
  id: string;
  kind: "entrance" | "corridor" | "junction" | "service";
  name?: string;
}

export interface MapEdge {
  id: string;
  from: string;
  to: string;
  bidirectional: boolean;
  lengthMeters: number;
  accessible?: boolean;
  closed?: boolean;
}

export interface Destination {
  id: string;
  name: string;
  category: DestinationCategory;
  nodeId: string;
  aliases: string[];
}

export interface NavigationMap {
  schemaVersion: ContractVersion;
  floorId: string;
  name: string;
  units: "meters";
  coordinateSystem: MapCoordinateSystem;
  geometryStatus: "illustrative" | "measured";
  nodes: MapNode[];
  edges: MapEdge[];
  destinations: Destination[];
  sources: SourceMetadata[];
}

export type NavigationAction =
  | {
      type: "START_NAVIGATION";
      destinationId: string;
    }
  | {
      type: "STOP_NAVIGATION";
    };

export type RouteState =
  | "planned"
  | "active"
  | "completed"
  | "cancelled"
  | "interrupted";

export interface RouteContract {
  schemaVersion: ContractVersion;
  id: string;
  destinationId: string;
  floorId: string;
  state: RouteState;
  points: MetricCoordinate[];
  segments: string[];
  estimatedDistanceMeters: number;
  estimatedDurationSeconds: number;
  createdAt: string;
  updatedAt: string;
  sources: SourceMetadata[];
}

export interface Pose {
  timestamp: string;
  trackingState: TrackingState;
  position: {
    x: number;
    y: number;
    z: number;
  };
  orientation: {
    x: number;
    y: number;
    z: number;
    w: number;
  };
  confidence: number;
}

export interface PoseValidity {
  valid: boolean;
  trackingState: TrackingState;
  reasons: string[];
}

export interface CalibratedMapPosition {
  floorId: string;
  mapPosition: MetricCoordinate;
  units: "meters";
  frame: "map";
  calibrationId: string;
  validity: PoseValidity;
  calibratedAt: string;
  sources: SourceMetadata[];
}

export interface ChatContext {
  conversationId?: string;
  demoFlightId?: string;
}

export interface ChatRequest {
  contractVersion: ContractVersion;
  message: string;
  context?: ChatContext;
  calibratedPosition?: CalibratedMapPosition;
}

export interface ChatResponse {
  id: string;
  contractVersion: ContractVersion;
  mode: "mock" | "live";
  message: string;
  actions: NavigationAction[];
  sources: SourceMetadata[];
  createdAt: string;
}

export type ApiFailureCode =
  | "INVALID_REQUEST"
  | "DESTINATION_NOT_FOUND"
  | "FLIGHT_NOT_FOUND"
  | "MOCK_LIMITATION"
  | "CONTRACT_VALIDATION_FAILED"
  | "INTERNAL_ERROR";

export interface ApiErrorResponse {
  contractVersion: ContractVersion;
  error: {
    code: ApiFailureCode;
    message: string;
    requestId: string;
    details?: Array<{
      field: string;
      message: string;
    }>;
  };
}

export interface DestinationMatch {
  id: string;
  name: string;
  category: DestinationCategory;
  nodeId: string;
  matchedAlias: string;
}

export interface DestinationLookupResponse {
  contractVersion: ContractVersion;
  query: string;
  status: "match" | "no_match";
  results: DestinationMatch[];
  sources: SourceMetadata[];
  generatedAt: string;
}

export interface FlightInfoResponse {
  contractVersion: ContractVersion;
  synthetic: boolean;
  flight: {
    id: string;
    flightNumber: string;
    airline: string;
    status:
      | "on_time"
      | "delayed"
      | "boarding"
      | "gate_changed"
      | "cancelled"
      | "unknown";
    gateDestinationId: string;
    scheduledDepartureAt: string;
    updatedAt: string;
  };
  sources: SourceMetadata[];
  generatedAt: string;
}

export interface AirportInfoResponse {
  contractVersion: ContractVersion;
  query: string;
  answer: string;
  synthetic: boolean;
  sources: SourceMetadata[];
  generatedAt: string;
}

export interface HealthResponse {
  contractVersion: ContractVersion;
  status: "ok";
  mode: "mock" | "live";
  service: "aerolens-api";
}
