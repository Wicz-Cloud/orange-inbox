import { expect, it, vi } from "vitest";
import { findOrCreateThread } from "./thread";

const state = vi.hoisted(() => ({ binds: [] as unknown[][] }));
vi.mock("./mail-db", () => ({
  getActiveMailDbs: async () => [
    {
      id: "primary",
      db: {
        prepare: () => ({
          bind: (...args: unknown[]) => {
            state.binds.push(args);
            return { first: async () => ({ thread_id: "t1" }) };
          },
        }),
      },
    },
  ],
}));

// D1 allows 100 bound parameters. The sender controls this header, so a long
// one must not stop the message from being stored.
it("threads a message with hundreds of references", async () => {
  const references = Array.from({ length: 300 }, (_, i) => `<${i}@x>`);
  const match = await findOrCreateThread({} as never, "m", {
    references,
    inReplyTo: null,
    subject: "Hi",
  } as never);
  expect(match.threadId).toBe("t1");
  expect(state.binds[0]).toEqual(["m", JSON.stringify(references)]);
});
