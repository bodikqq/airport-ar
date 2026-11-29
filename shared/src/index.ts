import Ajv2020 from "ajv/dist/2020.js";
import type { AnySchemaObject, ErrorObject, ValidateFunction } from "ajv";

import actionSchema from "../schemas/v1/action.schema.json";
import airportInfoSchema from "../schemas/v1/airport-info.schema.json";
import calibratedPositionSchema from "../schemas/v1/calibrated-position.schema.json";
import chatRequestSchema from "../schemas/v1/chat-request.schema.json";
import chatResponseSchema from "../schemas/v1/chat-response.schema.json";
import destinationLookupSchema from "../schemas/v1/destination-lookup.schema.json";
import errorSchema from "../schemas/v1/error.schema.json";
import flightInfoSchema from "../schemas/v1/flight-info.schema.json";
import healthSchema from "../schemas/v1/health.schema.json";
import mapSchema from "../schemas/v1/map.schema.json";
import poseSchema from "../schemas/v1/pose.schema.json";
import routeSchema from "../schemas/v1/route.schema.json";
import sourceSchema from "../schemas/v1/source.schema.json";
import chatResponseV11Schema from "../schemas/v1.1/chat-response.schema.json";
import liveFlightBoardSchema from "../schemas/v1.1/live-flight-board.schema.json";
import sourceWhitelistSchema from "../schemas/v1.1/source-whitelist.schema.json";
import sourceV11Schema from "../schemas/v1.1/source.schema.json";
import userDocumentSchema from "../schemas/v1.1/user-document.schema.json";
import userDocumentRequestSchema from "../schemas/v1.1/user-document-request.schema.json";

import { findMapSemanticIssues } from "./semantic-map.js";
import type {
  AirportInfoResponse,
  ApiErrorResponse,
  CalibratedMapPosition,
  ChatRequest,
  ChatResponse,
  DestinationLookupResponse,
  FlightInfoResponse,
  HealthResponse,
  LiveFlightBoardResponse,
  NavigationAction,
  NavigationMap,
  Pose,
  RouteContract,
  SourceMetadata,
  SourceWhitelistResponse,
  UserDocumentRequest,
  UserDocumentSummary,
} from "./types.js";
import type { ContractIssue, ValidationResult } from "./validation-types.js";

export * from "./types.js";
export type { ContractIssue, ValidationResult } from "./validation-types.js";
export * from "./core/text.js";
export * from "./core/destination-resolver.js";
export * from "./core/route-planner.js";
export * from "./core/navigation-service.js";
export * from "./core/assistant-service.js";
export * from "./core/voice-input.js";

const schemas = {
  action: actionSchema,
  airportInfo: airportInfoSchema,
  calibratedPosition: calibratedPositionSchema,
  chatRequest: chatRequestSchema,
  chatResponse: chatResponseSchema,
  destinationLookup: destinationLookupSchema,
  error: errorSchema,
  flightInfo: flightInfoSchema,
  health: healthSchema,
  map: mapSchema,
  pose: poseSchema,
  route: routeSchema,
  source: sourceSchema,
  sourceV11: sourceV11Schema,
  sourceWhitelist: sourceWhitelistSchema,
  userDocument: userDocumentSchema,
  userDocumentRequest: userDocumentRequestSchema,
  liveFlightBoard: liveFlightBoardSchema,
  chatResponseV11: chatResponseV11Schema,
} as const;

type ContractName = keyof typeof schemas;

const ajv = new Ajv2020({
  allErrors: true,
  strict: true,
  strictNumbers: true,
});

for (const schema of Object.values(schemas)) {
  ajv.addSchema(schema as AnySchemaObject);
}

function getValidator(name: ContractName): ValidateFunction {
  const schema = schemas[name] as { $id: string };
  const validator = ajv.getSchema(schema.$id);
  if (validator === undefined) {
    throw new Error(`No validator registered for ${name}.`);
  }
  return validator;
}

function toIssue(error: ErrorObject): ContractIssue {
  const path = error.instancePath
    ? `$${error.instancePath.replaceAll("/", ".")}`
    : "$";
  return {
    path,
    code: error.keyword.toUpperCase(),
    message: error.message ?? "Schema validation failed.",
  };
}

function validateSchema<T>(name: ContractName, input: unknown): ValidationResult<T> {
  const validate = getValidator(name);
  if (validate(input)) {
    return {
      valid: true,
      value: input as T,
      issues: [],
    };
  }

  return {
    valid: false,
    issues: (validate.errors ?? []).map(toIssue),
  };
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function combine<T>(
  base: ValidationResult<T>,
  semanticIssues: ContractIssue[],
): ValidationResult<T> {
  if (!base.valid || semanticIssues.length === 0) {
    return base;
  }
  return {
    ...base,
    valid: false,
    issues: semanticIssues,
  };
}

export function validateSource(input: unknown): ValidationResult<SourceMetadata> {
  const legacy = validateSchema<SourceMetadata>("source", input);
  if (legacy.valid) {
    return legacy;
  }
  return validateSchema<SourceMetadata>("sourceV11", input);
}

export function validateSourceV11(
  input: unknown,
): ValidationResult<SourceMetadata> {
  return validateSchema("sourceV11", input);
}

export function validateAction(input: unknown): ValidationResult<NavigationAction> {
  return validateSchema("action", input);
}

export function validateMap(input: unknown): ValidationResult<NavigationMap> {
  const base = validateSchema<NavigationMap>("map", input);
  if (!base.valid || base.value === undefined) {
    return base;
  }
  return combine(base, findMapSemanticIssues(base.value));
}

export function validateRoute(input: unknown): ValidationResult<RouteContract> {
  const base = validateSchema<RouteContract>("route", input);
  if (!base.valid || base.value === undefined) {
    return base;
  }
  const issues: ContractIssue[] = [];
  base.value.points.forEach((point, index) => {
    if (!finite(point.x) || !finite(point.z)) {
      issues.push({
        path: `$.points[${index}]`,
        code: "NON_FINITE_COORDINATE",
        message: "Route points must contain finite x/z coordinates.",
      });
    }
  });
  return combine(base, issues);
}

export function validatePose(input: unknown): ValidationResult<Pose> {
  const base = validateSchema<Pose>("pose", input);
  if (!base.valid || base.value === undefined) {
    return base;
  }
  const issues: ContractIssue[] = [];
  const values = [
    base.value.position.x,
    base.value.position.y,
    base.value.position.z,
    base.value.orientation.x,
    base.value.orientation.y,
    base.value.orientation.z,
    base.value.orientation.w,
  ];
  if (!values.every(finite)) {
    issues.push({
      path: "$",
      code: "NON_FINITE_POSE",
      message: "Pose position and orientation values must be finite.",
    });
  }
  const quaternionLength = Math.hypot(
    base.value.orientation.x,
    base.value.orientation.y,
    base.value.orientation.z,
    base.value.orientation.w,
  );
  if (!finite(quaternionLength) || Math.abs(quaternionLength - 1) > 0.01) {
    issues.push({
      path: "$.orientation",
      code: "INVALID_QUATERNION",
      message: "Pose orientation must be a normalized quaternion.",
    });
  }
  return combine(base, issues);
}

export function validateCalibratedPosition(
  input: unknown,
): ValidationResult<CalibratedMapPosition> {
  const base = validateSchema<CalibratedMapPosition>("calibratedPosition", input);
  if (!base.valid || base.value === undefined) {
    return base;
  }
  const issues: ContractIssue[] = [];
  if (!finite(base.value.mapPosition.x) || !finite(base.value.mapPosition.z)) {
    issues.push({
      path: "$.mapPosition",
      code: "NON_FINITE_COORDINATE",
      message: "Calibrated map position must contain finite x/z coordinates.",
    });
  }
  if (
    base.value.validity.valid &&
    base.value.validity.trackingState !== "tracked"
  ) {
    issues.push({
      path: "$.validity",
      code: "INVALID_POSE_VALIDITY",
      message: "A valid map position requires tracked pose state.",
    });
  }
  return combine(base, issues);
}

export function validateChatRequest(input: unknown): ValidationResult<ChatRequest> {
  return validateSchema("chatRequest", input);
}

export function validateChatResponse(input: unknown): ValidationResult<ChatResponse> {
  if (
    typeof input === "object" &&
    input !== null &&
    "contractVersion" in input &&
    input.contractVersion === "1.1.0"
  ) {
    return validateSchema("chatResponseV11", input);
  }
  return validateSchema("chatResponse", input);
}

export function validateErrorResponse(
  input: unknown,
): ValidationResult<ApiErrorResponse> {
  return validateSchema("error", input);
}

export function validateDestinationLookup(
  input: unknown,
): ValidationResult<DestinationLookupResponse> {
  return validateSchema("destinationLookup", input);
}

export function validateFlightInfo(
  input: unknown,
): ValidationResult<FlightInfoResponse> {
  return validateSchema("flightInfo", input);
}

export function validateAirportInfo(
  input: unknown,
): ValidationResult<AirportInfoResponse> {
  return validateSchema("airportInfo", input);
}

export function validateSourceWhitelist(
  input: unknown,
): ValidationResult<SourceWhitelistResponse> {
  return validateSchema("sourceWhitelist", input);
}

export function validateUserDocument(
  input: unknown,
): ValidationResult<UserDocumentSummary> {
  return validateSchema("userDocument", input);
}

export function validateUserDocumentRequest(
  input: unknown,
): ValidationResult<UserDocumentRequest> {
  return validateSchema("userDocumentRequest", input);
}

export function validateLiveFlightBoard(
  input: unknown,
): ValidationResult<LiveFlightBoardResponse> {
  return validateSchema("liveFlightBoard", input);
}

export function validateHealth(input: unknown): ValidationResult<HealthResponse> {
  return validateSchema("health", input);
}
