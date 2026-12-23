import { expect, it } from "vitest";
import { actionItemOwners } from "./service";

const room = [
  { email: "priya@quillbrook.example", name: "Priya Nand", external: true },
  { email: "ruth@example.com", name: "Ruth Calder", external: false },
  { email: "ruth.vale@quillbrook.example", name: "Ruth Vale", external: true },
];

it("gives an action item to the one person in the room it names, and guesses nobody", () => {
  const whose = actionItemOwners(room);
  expect(whose("Priya Nand")?.external).toBe(true);
  expect(whose("priya")?.email).toBe("priya@quillbrook.example");
  expect(whose("ruth@example.com")?.external).toBe(false);
  // Two people share the first name, so it alone is nobody.
  expect(whose("Ruth")).toBeNull();
  expect(whose("Sales")).toBeNull();
  expect(whose(null)).toBeNull();
});
