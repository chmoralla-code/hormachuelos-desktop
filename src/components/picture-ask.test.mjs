// Which messages turn a reply into the picture-only view.
//   node --test src/components/picture-ask.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { pictureAsk } from "./picture-ask.ts";

test("asks for a picture or a clip", () => {
  assert.equal(pictureAsk("generate an image of two cats"), "image");
  assert.equal(pictureAsk("draw a dragon"), "image");
  assert.equal(pictureAsk("make a short video clip of the sea"), "video");
  assert.equal(pictureAsk("regenerate it but make the fire blue"), "image");
});

test("follow-ups right after a picture keep the picture view", () => {
  assert.equal(pictureAsk("make it blue", "image"), "image");
  assert.equal(pictureAsk("change the color to gold", "image"), "image");
});

test("questions, text and project work are not picture asks", () => {
  assert.equal(pictureAsk("How do I make a portrait mode photo on iPhone?"), null);
  assert.equal(pictureAsk("regenerate your last answer"), null);
  assert.equal(pictureAsk("make the logo bigger on the page"), null);
  assert.equal(pictureAsk("now create an Instagram caption", "image"), null);
  assert.equal(pictureAsk("add tests", "image"), null);
  assert.equal(pictureAsk("change the wallpaper to blue"), null);
});
