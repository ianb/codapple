import assert from "node:assert/strict";
import { test } from "node:test";
import { replay } from "../src/cli/dev.js";
import { initModel } from "../src/client/app/model.js";
import type { Msg } from "../src/client/app/model.js";
import type { ClientLogRecord } from "../src/shared/protocol.js";

const rec = (seq: number, kind: ClientLogRecord["kind"], data: unknown, session = "a"): ClientLogRecord => ({ session, seq, at: "", kind, data });
const tool: Msg = { type: "tool", tool: { mode: "pan" } };

test("replay folds a session's msgs from its init", () => {
  const { model, msgs } = replay([rec(0, "init", initModel({ session: "a" })), rec(1, "msg", tool), rec(2, "effect", {})], "a");
  assert.equal(msgs, 1);
  assert.deepEqual(model.tool, { mode: "pan" });
});

test("replay refuses a session with no init, and one with a gap", () => {
  assert.throws(() => replay([rec(5, "msg", tool)], "a"), /no init/);
  assert.throws(() => replay([rec(0, "init", initModel({ session: "a" })), rec(3, "msg", tool)], "a"), /skips from seq 0 to 3/);
});

test("replay starts from the last init at or before upto (a replace writes one)", () => {
  const later = { ...initModel({ session: "a" }), tool: { mode: "label" as const } };
  const log = [rec(0, "init", initModel({ session: "a" })), rec(1, "msg", tool), rec(2, "init", later)];
  assert.deepEqual(replay(log, "a").model.tool, { mode: "label" });
  assert.deepEqual(replay(log, "a", 1).model.tool, { mode: "pan" });
});
