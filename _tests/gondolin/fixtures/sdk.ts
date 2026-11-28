// The Gondolin SDK for tests: the launcher's own pinned tree, installed by
// `just test-deps` into _tests/.deps, never into the launcher's directory.
// loadGondolin also checks it against pins.json, so a stale copy stops here.
import path from "node:path";
import { loadGondolin } from "../../../gondolin/.config/gondolin/sdk.mjs";

export const GONDOLIN_DEPS = path.resolve(import.meta.dirname, "../../.deps/gondolin");

export async function gondolinSdk() {
  try { return await loadGondolin(GONDOLIN_DEPS); }
  catch { throw new Error("Gondolin SDK for tests is missing or older than pins.json; run: just test-deps"); }
}
