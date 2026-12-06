import { expect, it } from "vite-plus/test";

import { usageLimitsRefreshInput } from "./usageLimitsRefresh";

it("opens Limits with a view and forces a read only for the refresh button", () => {
  expect(usageLimitsRefreshInput(true)).toEqual({ limitsOnly: true, limitsRead: "view" });
  expect(usageLimitsRefreshInput(false)).toEqual({ limitsOnly: true, limitsRead: "refresh" });
});
