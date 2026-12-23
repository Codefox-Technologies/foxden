import { expect, it } from "vitest";
import { serverSettingPlace } from "../src/access/index.ts";

it("leads to Admin while it is connected, and to a command only for a product running alone", () => {
  expect(`Change it ${serverSettingPlace(true, "Cape", "cape")}.`).toBe("Change it in Foxden Admin, under Products, Cape, Settings, and restart it there.");
  expect(serverSettingPlace(false, "Cape", "cape")).toContain("foxden restart --product cape");
});
