import { beforeEach, expect, it, vi } from "vitest";
import { listThreads } from "./queries";

// D1 rejects a query with more than 100 bound parameters, so a list that grows
// with the mailbox has to go in as one JSON value.
const D1_MAX_PARAMS = 100;
const state = vi.hoisted(() => ({ binds: [] as unknown[][] }));

function fakeDb(rows: unknown[]) {
  const stmt = {
    bind: (...args: unknown[]) => {
      state.binds.push(args);
      return stmt;
    },
    all: async () => ({ results: rows }),
  };
  return { prepare: () => stmt };
}
vi.mock("./db", () => ({ getDb: () => fakeDb([]) }));
vi.mock("./mail-db", () => ({
  getActiveMailDbs: async () => [
    { id: "primary", db: fakeDb(Array.from({ length: 300 }, (_, i) => ({ thread_id: `t${i}` }))) },
  ],
}));

beforeEach(() => {
  state.binds = [];
});

it.each([
  ["category", { category: "primary" as const }],
  ["triage", { triage: { isMarketing: 0 as const, isActionItem: 1 as const } }],
])("lists a mailbox with 300 threads by %s", async (_name, opts) => {
  await listThreads("u", { mailboxId: "m", ...opts });
  const last = state.binds.at(-1)!;
  expect(last.length).toBeLessThanOrEqual(D1_MAX_PARAMS);
  expect(JSON.parse(last[2] as string)).toHaveLength(300);
});
