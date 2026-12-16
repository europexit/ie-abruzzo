import test from "node:test";
import assert from "node:assert/strict";
import { SocialShareButtons, buildSocialShareUrls } from "./SocialShareButtons.js";

test("SocialShareButtons builds encoded share URLs and imports safely in Node", () => {
  assert.equal(typeof SocialShareButtons, "function");
  const urls = buildSocialShareUrls("https://example.com/post?a=1", "Hello World");
  assert.equal(urls.twitter, "https://twitter.com/intent/tweet?url=https%3A%2F%2Fexample.com%2Fpost%3Fa%3D1&text=Hello%20World");
  assert.equal(urls.linkedin, "https://www.linkedin.com/sharing/share-offsite/?url=https%3A%2F%2Fexample.com%2Fpost%3Fa%3D1");
});
