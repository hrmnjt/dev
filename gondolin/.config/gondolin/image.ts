import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { CONFIG_DIR, pins, readJson } from "./policy.ts";
import { loadGondolin } from "./sdk.ts";

export function imageSpec() {
  const arch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : null;
  if (!arch) throw new Error("Agent VMs require an arm64 or x64 host.");
  const hash = createHash("sha256").update(arch);
  for (const file of [
    "pins.json",
    "Dockerfile",
    "guest/clipboard.ts",
    "guest/agent-enter",
    "guest/check-clis.ts",
  ])
    hash.update(file).update(fs.readFileSync(path.join(CONFIG_DIR, file)));
  return { schema: 1, arch, fingerprint: hash.digest("hex"), pins };
}
export function imageDirectory(spec = imageSpec()) {
  return path.join(os.homedir(), ".local/share/agent-vm/images", spec.fingerprint);
}
function isBuilt(spec, directory) {
  try {
    return (
      readJson(path.join(directory, "agent-image.json")).fingerprint === spec.fingerprint &&
      fs.existsSync(path.join(directory, "manifest.json"))
    );
  } catch {
    return false;
  }
}
export function requireImage() {
  const spec = imageSpec(),
    directory = imageDirectory(spec);
  if (!isBuilt(spec, directory))
    throw new Error(
      "Pinned Gondolin image missing or stale. On the Mac install Docker/Podman, then run: agent-vm build",
    );
  return { spec, directory };
}
// What a test may put in place of the real thing.
type BuildDependencies = {
  sdk?: { buildAssets: (config: object, options: { outputDir: string }) => Promise<unknown> };
  run?: (file: string, args: string[], options: object) => unknown;
};
export async function buildImage(runtime = "docker", dependencies: BuildDependencies = {}) {
  if (!["docker", "podman"].includes(runtime))
    throw new Error("Use: agent-vm build docker|podman (install and start it on the Mac first).");
  const spec = imageSpec(),
    output = imageDirectory(spec);
  // Same fingerprint, same pinned inputs: a complete image is not built again.
  if (isBuilt(spec, output)) {
    console.log(`Already built: ${output}\nDelete that folder to build it again.`);
    return;
  }
  const run = dependencies.run ?? (await import("node:child_process")).execFileSync;
  const { buildAssets } = dependencies.sdk ?? (await loadGondolin());
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "agent-vm-build-"));
  let staging;
  try {
    for (const file of ["Dockerfile", "pins.json", "guest"])
      fs.cpSync(path.join(CONFIG_DIR, file), path.join(scratch, file), { recursive: true });
    fs.writeFileSync(path.join(scratch, "agent-image.json"), JSON.stringify(spec));
    const tag = "agent-vm:" + spec.fingerprint.slice(0, 16);
    const platform = spec.arch === "aarch64" ? "arm64" : "amd64";
    // One argument per pin: the Dockerfile declares each beside the step that
    // uses it, so a bump re-runs that step and what follows, not every download.
    const pinned = {
      NODE_IMAGE: pins.nodeImage,
      UV_IMAGE: pins.uvImage,
      PLAYWRIGHT: pins.playwright,
      AGY: pins.agy,
      AGY_BUILD: pins.agyBuild,
      AGY_SHA512: pins.agySha512[platform],
      CLAUDE: pins.claude,
      JUST: pins.just,
      JUST_SHA256: pins.justSha256[platform],
    };
    run(
      runtime,
      [
        "build",
        "--platform",
        "linux/" + platform,
        ...Object.entries(pinned).flatMap(([name, value]) => ["--build-arg", `${name}=${value}`]),
        "-t",
        tag,
        scratch,
      ],
      { stdio: "inherit" },
    );
    // Running VMs read this image's files until they exit, and the SDK writes
    // over the files it finds. So build beside the image and swap whole folders:
    // a file in use is unlinked, never rewritten. A failed build changes nothing.
    fs.mkdirSync(path.dirname(output), { recursive: true });
    staging = fs.mkdtempSync(output + ".");
    const built = path.join(staging, "new");
    await buildAssets(
      {
        arch: spec.arch,
        distro: "alpine",
        alpine: { version: pins.alpine },
        oci: { image: tag, runtime, pullPolicy: "never" },
        runtimeDefaults: { rootfsMode: "cow" },
      },
      { outputDir: built },
    );
    // This marker is written only after the complete build, and checked again in-guest.
    fs.writeFileSync(path.join(built, "agent-image.json"), JSON.stringify(spec, null, 2) + "\n");
    if (fs.existsSync(output)) fs.renameSync(output, path.join(staging, "old"));
    fs.renameSync(built, output);
    console.log(`Built ${output}`);
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
