import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { FORK } from "@t3tools/shared/forkIdentity";

import { findFirstAvailableOffset } from "./dev-runner.ts";

describe("findFirstAvailableOffset", () => {
  it.effect("never picks the fork's own Tailscale HTTPS port as the web port", () =>
    Effect.gen(function* () {
      const probed: Array<number> = [];
      const offset = yield* findFirstAvailableOffset({
        startOffset: FORK.tailscaleServePort - 5733,
        requireServerPort: false,
        requireWebPort: true,
        checkPortAvailability: (port) => {
          probed.push(port);
          return Effect.succeed(true);
        },
      });

      assert.equal(offset, FORK.tailscaleServePort - 5733 + 1);
      assert.deepStrictEqual(probed, [FORK.tailscaleServePort + 1]);
    }),
  );
});
