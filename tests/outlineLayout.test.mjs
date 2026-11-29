import assert from "node:assert/strict";
import test from "node:test";
import { outlineWidthForContent } from "../src/content/features/conversationOutline/rendering.ts";

test("keeps a gutter to the measured transcript and hides an unusably narrow outline", () => {
  assert.equal(outlineWidthForContent(1712, 1402), 268);
  assert.equal(outlineWidthForContent(1440, 1266), 138);
  assert.equal(outlineWidthForContent(1366, 1229), 0);
  assert.equal(outlineWidthForContent(1280, 1186), 0);
  assert.equal(outlineWidthForContent(1280, 1024), 220);
  assert.equal(outlineWidthForContent(1440, 1276), 128);
  assert.equal(outlineWidthForContent(1440, 1276.1), 0);
});
