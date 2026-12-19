import assert from "node:assert/strict";
import { test } from "node:test";
import { keepAwake } from "../../gondolin/.config/gondolin/caffeinate.ts";

// What the guest writes to its terminal may keep the Mac awake and nothing
// more: one assertion however fast its status flips, none after the session.
test("guest status holds one sleep assertion at a time, and none once the session ends", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let held = 0;
  let released = 0;
  const awake = keepAwake(() => {
    held++;
    return () => released++;
  });
  const status = (state: string) =>
    awake.read(Buffer.from(`\x1b]7501;state=${state}:app=claude-code\x07`));
  for (let i = 0; i < 1000; i++) {
    status("working");
    status("idle");
  }
  assert.deepEqual([held, released], [1, 0]);
  t.mock.timers.tick(30_000);
  assert.deepEqual([held, released], [1, 1]);
  status("working");
  awake.close();
  status("working");
  assert.deepEqual([held, released], [2, 2]);
});
