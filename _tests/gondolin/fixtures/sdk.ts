// The Gondolin SDK for tests: the launcher's own pinned tree, installed by
// `just deps` into _tests/.deps, never into the launcher's directory.
// loadGondolin also checks it against pins.json, so a stale copy stops here.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadGondolin } from "../../../gondolin/.config/gondolin/sdk.ts";

export const GONDOLIN_DEPS = path.resolve(import.meta.dirname, "../../.deps/gondolin");

export async function gondolinSdk() {
  try {
    return await loadGondolin(GONDOLIN_DEPS);
  } catch {
    throw new Error("Gondolin SDK for tests is missing or older than pins.json; run: just deps");
  }
}

export async function gondolinInternals() {
  const base = path.join(GONDOLIN_DEPS, "node_modules/@earendil-works/gondolin/dist/src");
  const [{ NativeVfs }, { MountRouterProvider }] = await Promise.all([
    import(pathToFileURL(path.join(base, "native/vfs.js")).href),
    import(pathToFileURL(path.join(base, "vfs/mounts.js")).href),
  ]);
  return { NativeVfs, MountRouterProvider };
}
