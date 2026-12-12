// Per-chat confinement, as the app sends it to the runner (see runner/confine.ts for the enforcement).
// The rule itself lives in shared/confine.ts (one definition for app + runner); this module only
// re-exports it under the app-side names its callers use.
export { scopeFor, type ConfineScope } from "../shared/confine.js";
