import { assert, it } from "@effect/vitest";

import { iosProjectName } from "./mobile-native-client.ts";

it("names the iOS project after the fork's dev app, not upstream's", () => {
  assert.strictEqual(iosProjectName, "T3ExtendDev");
});
