import type {
  CalibratedMapPosition,
  NavigationAction,
  Pose,
} from "@aerolens/shared";

export interface XrSessionState {
  supported: boolean;
  active: boolean;
  trackingState: Pose["trackingState"];
}

/**
 * Runtime-neutral seam for a future IWSDK adapter. This foundation intentionally
 * ships no implementation and no simulated tracking.
 */
export interface XrAdapter {
  getSessionState(): Promise<XrSessionState>;
  getPose(): Promise<Pose>;
  getCalibratedMapPosition(): Promise<CalibratedMapPosition>;
  applyNavigationAction(action: NavigationAction): Promise<void>;
  dispose(): Promise<void>;
}

export interface XrAdapterFactory {
  create(): Promise<XrAdapter>;
}
