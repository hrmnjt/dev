// clipboard-image.ts runs on the Mac with the user's rights: it reads a file
// named in the prompt, attaches it and deletes it. It must do that only for
// the temporary files Pi's own Ctrl+V handler creates.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { transformClipboardImagePaths } from "../../pi/.pi/agent/extensions/clipboard-image.ts";

function directory(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "clipboard-image-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const clipboardName = () => `pi-clipboard-${randomUUID()}.png`;

test("a Pi clipboard file is attached once and then removed", async t => {
  const temp = directory(t),
    file = path.join(temp, clipboardName());
  fs.writeFileSync(file, "image bytes");
  const result = await transformClipboardImagePaths(`look at ${file} and again ${file}`, [], temp);
  assert.deepEqual(result.attachedPaths, [file]);
  assert.deepEqual(result.images, [
    { type: "image", data: Buffer.from("image bytes").toString("base64"), mimeType: "image/png" },
  ]);
  assert.ok(!result.text.includes(file), "the host path does not reach the model");
  assert.equal(fs.existsSync(file), false);
});

test("other paths in a prompt are never read or deleted", async t => {
  const temp = directory(t),
    elsewhere = directory(t);
  const plain = path.join(temp, "secret.png"),
    outside = path.join(elsewhere, clipboardName());
  fs.writeFileSync(plain, "private");
  fs.writeFileSync(outside, "private");
  const text = `see ${plain} and ${outside}`;
  const result = await transformClipboardImagePaths(text, [], temp);
  assert.deepEqual([result.images, result.attachedPaths, result.failedPaths], [[], [], []]);
  assert.equal(result.text, text);
  assert.ok(fs.existsSync(plain) && fs.existsSync(outside));
});

test("a link with a clipboard name is refused and its target survives", async t => {
  const temp = directory(t),
    target = path.join(directory(t), "private.png");
  const link = path.join(temp, clipboardName());
  fs.writeFileSync(target, "private");
  fs.symlinkSync(target, link);
  const result = await transformClipboardImagePaths(`see ${link}`, [], temp);
  assert.deepEqual(result.images, []);
  assert.deepEqual(result.failedPaths, [link]);
  assert.equal(fs.readFileSync(target, "utf8"), "private");
});
