export type BackendMode = "mock" | "live";
export type ModeStatusState = "checking" | "ok" | "error";

export function modeStatusText(mode: BackendMode): string {
  return mode === "live" ? "Live · Košice knowledge base" : "Mock mode";
}

export function modeStatusClass(state: ModeStatusState): string {
  return `status-pill status-pill--${state}`;
}
