// hex-settings.ts writes Hex's settings through the `hex` command. Lowering a
// retention there deletes dictation history, meetings or captures, so a table
// holding such a row must be refused as a whole, before anything is written.
import assert from "node:assert/strict";
import { test } from "node:test";

import { configDiffers, plan } from "../../_scripts/hex-settings.ts";

const listed = (key: string, value: unknown) => ({ key, value, writable: true, available: true });

test("a table with a retention row is refused, whatever Hex reports for it", () => {
  const harmless = { key: "sound_effects", desired: "false", why: "" };
  assert.equal(plan([harmless], [listed("sound_effects", true)]).length, 1);
  for (const key of [
    "history_retention",
    "meetings.retention",
    "meetings.audio_retention",
    "capture.media_days",
    "capture.bundle_days",
  ]) {
    const rows = [harmless, { key, desired: "day", why: "" }];
    assert.throws(() => plan(rows, [listed("sound_effects", true), listed(key, "forever")]));
  }
});

test("a Hex config written by hand is refused, not replaced", () => {
  const source = "// Written by hex-settings.ts\nnew\n";
  assert.equal(configDiffers(null, source), true);
  assert.equal(configDiffers("// Written by hex-settings.ts\nold\n", source), true);
  assert.throws(() => configDiffers("export default {}\n", source));
});
