import { describe, expect, it } from "vitest";
import { withArticle } from "./rail-sections";

describe("withArticle: a space type's singular after a or an", () => {
  it("takes the article its first letter calls for", () => {
    expect(withArticle("Client")).toBe("a client");
    expect(withArticle("Engagement")).toBe("an engagement");
    expect(withArticle("A-project")).toBe("an a-project");
  });

  it("keeps an initialism as it was written", () => {
    expect(withArticle("NHS trust")).toBe("a NHS trust");
  });
});
