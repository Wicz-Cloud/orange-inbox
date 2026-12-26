import { expect, it, vi } from "vitest";
import { sanitiseQuery } from "./search";

vi.mock("./db", () => ({ getDb: () => null }));
vi.mock("./mail-db", () => ({ getActiveMailDbs: () => [] }));

// FTS5 rejects bare `@`, `.`, `-`, `*` and parentheses, and reads AND/OR/NOT
// as operators, so every word has to arrive quoted.
it.each([
  ["alice@example.com", '"alice@example.com"'],
  ["follow-up  invoice", '"follow-up" "invoice"'],
  ["this AND (that*", '"this" "AND" "(that*"'],
  ['say "hello', '"say" """hello"'],
])("quotes every word of %j", (query, expected) => {
  expect(sanitiseQuery(query)).toBe(expected);
});

it("treats a blank query as no query", () => {
  expect(sanitiseQuery("  ")).toBeNull();
});
