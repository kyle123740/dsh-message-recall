/**
 * Round-trip a tombstone through the REAL persistence backend, offline.
 *
 * The user-visible symptom was "delete works, comes back after a restart", and
 * decoding the stored logs proved the tombstones never reached disk. This test
 * writes the exact event dsh-message-recall writes through
 * @deepseek-ai/dsh-session-persistence-jsonl into a temp root, flushes, and reads
 * it back through the backend's own reader — so "does it survive a restart" is
 * answered without a running app.
 *
 * Usage: node scripts/verify-persistence.mjs
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Context } from "@deepseek-ai/cordis";
import { createAssistantMessage, createSystemMessage, createToolResultMessage, createUserMessage } from "@deepseek-ai/dsh-llm";
import * as sessMod from "@deepseek-ai/dsh-session";
import * as jsonlPersistence from "@deepseek-ai/dsh-session-persistence-jsonl";
import { applyRecall, migrateLegacyTombstones, PLACEHOLDER_TEXT, rewriteAssistantEditMessages } from "../lib/main.js";

const { SESSION_FORMAT_VERSION, SessionId } = sessMod;

let Session;
let foldSurface;
let ArraySessionData;
try {
	const storeMod = await import("@deepseek-ai/dsh-session-store");
	Session = storeMod.Session;
	foldSurface = storeMod.foldSurface;
} catch {}
try {
	ArraySessionData = (await import("@deepseek-ai/dsh-session-data")).ArraySessionData;
} catch {}
Session ??= sessMod.Session;
foldSurface ??= sessMod.foldSurface;

function createSession(id, events = [], meta) {
	if (typeof Session.create === "function") return Session.create(id, events, meta);
	const header = meta ?? { version: SESSION_FORMAT_VERSION, id, createdAt: Date.now(), cwd: process.cwd(), isSeeded: false };
	const data = new ArraySessionData({ header, events: [...events], inheritedEventCount: 0 }, undefined);
	return Session.fromData(data, { mode: events.length > 0 ? "restore" : "create" });
}

const failures = [];
function check(label, condition, detail) {
	if (condition) console.log(`  ok   ${label}`);
	else {
		failures.push(label);
		console.log(`  FAIL ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
	}
}

const root = mkdtempSync(join(tmpdir(), "mcr-persistence-"));
console.log(`root=${root}`);

const ctx = new Context();
await jsonlPersistence.apply(ctx, { root, compression: "zstd" });
const backend = ctx.get("sessionPersistence");

const id = SessionId("session-mcr-persistence-test");
const meta = { version: SESSION_FORMAT_VERSION, id, createdAt: Date.now(), cwd: process.cwd(), isSeeded: false };

// Build the exact event log the plugin produces, using the real Session.
// Order matters to the v4 lifecycle: `system/message` must sit inside an open
// turn+step, while `user/message` (the tombstone's shape) needs neither.
const session = createSession(id, [], meta);
session.append("turn/start", { turn: 1 });
session.append("step/start", { turn: 1, step: 1 });
session.append("system/message", { turn: 1, step: 1, message: createSystemMessage("persistence probe", "mcr-test") }, { surfaceOp: "append" });
const prompt = session.append("user/message", createUserMessage({ content: [{ type: "text", text: "will be deleted" }], source: { kind: "user" } }), { surfaceOp: "append" });
session.append("assistant/message", {
	turn: 1,
	step: 1,
	message: { id: "m-answer", role: "assistant", content: [{ type: "text", text: "answer" }], source: { kind: "model", provider: "p", model: "m" } },
	stream: [],
}, { surfaceOp: "append" });
session.append("step/end", { turn: 1, step: 1 });
session.append("turn/end", { turn: 1, reason: { kind: "completed" } });
const applied = applyRecall(session, { action: "delete", seq: prompt.seq });
const tombstone = session.snapshotEvents().find((event) => event.seq === applied.seq);
console.log(`  events=${session.snapshotEvents().length} tombstoneSeq=${tombstone.seq} liveSurface=${JSON.stringify([...session.surface.nodes])}`);

// Write them through the backend exactly like the persistence plugin does.
const handle = await backend.create(meta);
await handle.append(session.snapshotEvents());
await handle.flush();
await handle.close();

// Read back through the backend's own reader (the restart path).
const reader = await backend.open(id, "read");
const stored = await reader.read();
await reader.close();

const replaces = stored.events.filter((event) => event.surfaceOp !== undefined && event.surfaceOp !== "append");
const storedSurface = foldSurface(stored.events).nodes;
console.log(`  storedEvents=${stored.events.length} storedReplaces=${replaces.length} storedSurface=${JSON.stringify(storedSurface)}`);

check("every event round-trips", stored.events.length === session.snapshotEvents().length, { stored: stored.events.length, live: session.snapshotEvents().length });
check("the tombstone is on disk", replaces.length === 1, replaces.map((event) => event.seq));
check("the tombstone keeps its replace op", replaces[0]?.surfaceOp?.op === "replace" && replaces[0]?.surfaceOp?.startSeq === prompt.seq, replaces[0]?.surfaceOp);
check("the tombstone cites its shadowed node", Array.isArray(replaces[0]?.sourceEventSeqs) && replaces[0].sourceEventSeqs.includes(prompt.seq), replaces[0]?.sourceEventSeqs);
check("the plugin source survives", replaces[0]?.data?.source?.producer === "message-recall" && replaces[0]?.data?.source?.action === "delete", replaces[0]?.data?.source);
check("the custom removed list survives", Array.isArray(replaces[0]?.data?.source?.removed) && replaces[0].data.source.removed[0] === prompt.seq, replaces[0]?.data?.source?.removed);
check("replayed surface equals the live surface", JSON.stringify(storedSurface) === JSON.stringify([...session.surface.nodes]), { storedSurface, live: [...session.surface.nodes] });
check("the deleted prompt is gone from the replayed surface", !storedSurface.includes(prompt.seq), storedSurface);

// And the strongest statement: a Session rebuilt from disk derives the same history.
const reopened = createSession(id, stored.events, meta);
const derived = reopened.deriveMessages().map((message) => (message.content ?? []).filter((block) => block?.type === "text").map((block) => block.text).join(""));
check("a reopened Session does not derive the deleted text", !derived.some((text) => text.includes("will be deleted")), derived);
check("a reopened Session still derives the answer", derived.some((text) => text.includes("answer")), derived);
check("the tombstone carries the non-empty placeholder on disk", replaces[0]?.data?.content?.[0]?.text === PLACEHOLDER_TEXT, replaces[0]?.data?.content);

// Verify a legacy empty deleteFrom tombstone migrated via migrateLegacyTombstones
// round-trips cleanly with action:"migrate" and originalAction:"deleteFrom".
const migId = SessionId("session-mcr-migrate-persistence");
const migMeta = { version: SESSION_FORMAT_VERSION, id: migId, createdAt: Date.now(), cwd: process.cwd(), isSeeded: false };
const migSession = createSession(migId, [], migMeta);
migSession.append("turn/start", { turn: 1 });
const migPrompt = migSession.append("user/message", createUserMessage({ content: [{ type: "text", text: "old prompt" }], source: { kind: "user" } }), { surfaceOp: "append" });
migSession.append("turn/end", { turn: 1, reason: { kind: "completed" } });
migSession.append("user/message", createUserMessage({
	content: [],
	source: { kind: "user", producer: "message-recall", action: "deleteFrom", removed: [migPrompt.seq], kinds: ["user"], turn: 1, preview: "old prompt", truncated: false },
}), { surfaceOp: { op: "replace", startSeq: migPrompt.seq, endSeq: migPrompt.seq }, sourceEventSeqs: [migPrompt.seq] });
const migCount = migrateLegacyTombstones(migSession);
check("legacy deleteFrom tombstone migrated", migCount === 1, migCount);
const migHandle = await backend.create(migMeta);
await migHandle.append(migSession.snapshotEvents());
await migHandle.flush();
await migHandle.close();
const migReader = await backend.open(migId, "read");
const migStored = await migReader.read();
await migReader.close();
const migRepair = migStored.events.at(-1);
check("migrated tombstone round-trips with action:migrate", migRepair?.data?.source?.action === "migrate" && migRepair?.data?.source?.originalAction === "deleteFrom", migRepair?.data?.source);

// Verify a reroll replacement carrying the original user prompt round-trips cleanly.
const rerollId = SessionId("session-mcr-reroll-persistence");
const rerollMeta = { version: SESSION_FORMAT_VERSION, id: rerollId, createdAt: Date.now(), cwd: process.cwd(), isSeeded: false };
const rerollSession = createSession(rerollId, [], rerollMeta);
rerollSession.append("turn/start", { turn: 1 });
rerollSession.append("step/start", { turn: 1, step: 1 });
const rerollPrompt = rerollSession.append("user/message", createUserMessage({ content: [{ type: "text", text: "reroll prompt" }], source: { kind: "user" } }), { surfaceOp: "append" });
const rerollAnswer = rerollSession.append("assistant/message", {
	turn: 1,
	step: 1,
	message: { id: "m-reroll", role: "assistant", content: [{ type: "text", text: "old reply" }], source: { kind: "model", provider: "p", model: "m" } },
	stream: [],
}, { surfaceOp: "append" });
rerollSession.append("step/end", { turn: 1, step: 1 });
rerollSession.append("turn/end", { turn: 1, reason: { kind: "completed" } });
const rerolled = applyRecall(rerollSession, { action: "reroll", seq: rerollAnswer.seq });
const rrHandle = await backend.create(rerollMeta);
await rrHandle.append(rerollSession.snapshotEvents());
await rrHandle.flush();
await rrHandle.close();
const rrReader = await backend.open(rerollId, "read");
const rrStored = await rrReader.read();
await rrReader.close();
const rrNode = rrStored.events.find((e) => e.seq === rerolled.seq);
const rrReopened = createSession(rerollId, rrStored.events, rerollMeta);
const rrDerived = rrReopened.deriveMessages().map((m) => (m.content ?? []).filter((b) => b?.type === "text").map((b) => b.text).join(""));
check("reroll replacement round-trips with rerollPromptSeq", rrNode?.data?.source?.action === "reroll" && rrNode?.data?.source?.rerollPromptSeq === rerollPrompt.seq, rrNode?.data?.source);
check("reopened rerolled Session keeps prompt and drops old reply", rrDerived.some((t) => t.includes("reroll prompt")) && !rrDerived.some((t) => t.includes("old reply")), rrDerived);

// Verify linked recall (prompt + assistant reply) round-trips cleanly and stays gone on reopen.
const linkedId = SessionId("session-mcr-linked-recall-persistence");
const linkedMeta = { version: SESSION_FORMAT_VERSION, id: linkedId, createdAt: Date.now(), cwd: process.cwd(), isSeeded: false };
const linkedSession = createSession(linkedId, [], linkedMeta);
linkedSession.append("turn/start", { turn: 1 });
linkedSession.append("step/start", { turn: 1, step: 1 });
linkedSession.append("system/message", { turn: 1, step: 1, message: createSystemMessage("linked recall probe", "mcr-test") }, { surfaceOp: "append" });
const linkedPrompt = linkedSession.append("user/message", createUserMessage({ content: [{ type: "text", text: "linked prompt" }], source: { kind: "user" } }), { surfaceOp: "append" });
const linkedAnswer = linkedSession.append("assistant/message", {
	turn: 1,
	step: 1,
	message: { id: "m-linked", role: "assistant", content: [{ type: "text", text: "linked reply" }], source: { kind: "model", provider: "p", model: "m" } },
	stream: [],
}, { surfaceOp: "append" });
linkedSession.append("step/end", { turn: 1, step: 1 });
linkedSession.append("turn/end", { turn: 1, reason: { kind: "completed" } });
const linkedRes = applyRecall(linkedSession, { action: "recall", seq: linkedPrompt.seq });
check("linked recall shadows both prompt and reply", linkedRes.removed.includes(linkedPrompt.seq) && linkedRes.removed.includes(linkedAnswer.seq), linkedRes.removed);
const lrHandle = await backend.create(linkedMeta);
await lrHandle.append(linkedSession.snapshotEvents());
await lrHandle.flush();
await lrHandle.close();
const lrReader = await backend.open(linkedId, "read");
const lrStored = await lrReader.read();
await lrReader.close();
const lrReopened = createSession(linkedId, lrStored.events, linkedMeta);
const lrDerived = lrReopened.deriveMessages().map((m) => (m.content ?? []).filter((b) => b?.type === "text").map((b) => b.text).join(""));
check("reopened linked-recall Session drops both prompt and reply", !lrDerived.some((t) => t.includes("linked prompt")) && !lrDerived.some((t) => t.includes("linked reply")), lrDerived);

// Verify in-place user & assistant edit (with preserved tool-call) round-trip cleanly through v4 JSONL persistence.
const editId = SessionId("session-mcr-edit-persistence");
const editMeta = { version: SESSION_FORMAT_VERSION, id: editId, createdAt: Date.now(), cwd: process.cwd(), isSeeded: false };
const editSession = createSession(editId, [], editMeta);
editSession.append("turn/start", { turn: 1 });
editSession.append("step/start", { turn: 1, step: 1 });
editSession.append("system/message", { turn: 1, step: 1, message: createSystemMessage("edit probe", "mcr-test") }, { surfaceOp: "append" });
const editPrompt = editSession.append("user/message", createUserMessage({ content: [{ type: "text", text: "original prompt" }], source: { kind: "user" } }), { surfaceOp: "append" });
const editStepCall = editSession.append("assistant/message", {
	turn: 1,
	step: 1,
	message: createAssistantMessage({
		content: [{ type: "text", text: "original thinking" }, { type: "tool-call", id: "call-edit-1", name: "demo", arguments: "{}" }],
		source: { provider: "p", model: "m" },
	}),
	stream: [],
}, { surfaceOp: "append" });
editSession.append("tool/call", {
	turn: 1,
	step: 1,
	callId: "call-edit-1",
	name: "demo",
	arguments: "{}",
});
editSession.append("tool/result", {
	turn: 1,
	step: 1,
	message: createToolResultMessage({ callId: "call-edit-1", content: [{ type: "text", text: "tool out" }], isError: false }),
}, { surfaceOp: "append", sourceEventSeqs: [editStepCall.seq] });
editSession.append("step/end", { turn: 1, step: 1 });
editSession.append("turn/end", { turn: 1, reason: { kind: "completed" } });

applyRecall(editSession, { action: "edit", seq: editPrompt.seq, text: "edited prompt text" });
applyRecall(editSession, { action: "edit", seq: editStepCall.seq, text: "edited thinking text" });
const edHandle = await backend.create(editMeta);
await edHandle.append(editSession.snapshotEvents());
await edHandle.flush();
await edHandle.close();
const edReader = await backend.open(editId, "read");
const edStored = await edReader.read();
await edReader.close();
const edReopened = createSession(editId, edStored.events, editMeta);
const edRewritten = rewriteAssistantEditMessages(edReopened.deriveMessages());
const edAssistant = edRewritten.messages.find((m) => m.role === "assistant");
check("edit surface replays identically after disk round-trip", JSON.stringify(foldSurface(edStored.events).nodes) === JSON.stringify([...editSession.surface.nodes]));
check("reopened Session derives edited user prompt and drops original prompt", edReopened.deriveMessages().some((m) => m.role === "user" && m.content.some((b) => b.text === "edited prompt text")) && !edReopened.deriveMessages().some((m) => m.content.some((b) => b.text === "original prompt")));
check("reopened assistant edit rewrites back to assistant with preserved tool-call", edAssistant !== undefined && edAssistant.content.some((b) => b.type === "text" && b.text === "edited thinking text") && edAssistant.content.some((b) => b.type === "tool-call" && b.id === "call-edit-1"), edAssistant);

// The root cause, pinned: the durable format refuses `kind: "plugin"`, and a
// refusing encoder fails the whole batch — the event stays in memory, renders,
// and disappears on restart. This is what the v0.1.2 tombstone looked like.
const legacyId = SessionId("session-mcr-legacy-source");
const legacyMeta = { version: SESSION_FORMAT_VERSION, id: legacyId, createdAt: Date.now(), cwd: process.cwd(), isSeeded: false };
const legacy = createSession(legacyId, [], legacyMeta);
legacy.append("turn/start", { turn: 1 });
const legacyPrompt = legacy.append("user/message", createUserMessage({ content: [{ type: "text", text: "legacy" }], source: { kind: "user" } }), { surfaceOp: "append" });
legacy.append("user/message", createUserMessage({ content: [], source: { kind: "plugin", plugin: "message-recall", action: "delete" } }), { surfaceOp: { op: "replace", startSeq: legacyPrompt.seq, endSeq: legacyPrompt.seq }, sourceEventSeqs: [legacyPrompt.seq] });
let legacyError;
try {
	const legacyHandle = await backend.create(legacyMeta);
	await legacyHandle.append(legacy.snapshotEvents());
	await legacyHandle.flush();
	await legacyHandle.close();
} catch (error) {
	legacyError = error;
}
check("a `kind: \"plugin\"` source is refused by the durable format", legacyError !== undefined, legacyError === undefined ? "it was accepted" : undefined);
if (legacyError !== undefined) console.log(`       (${String(legacyError.message).split("\n")[0]})`);

await ctx.scope?.dispose?.();
rmSync(root, { recursive: true, force: true });
console.log(failures.length === 0 ? "\nALL PERSISTENCE CHECKS PASSED" : `\nFAILURES: ${failures.length} -> ${failures.join("; ")}`);
process.exit(failures.length === 0 ? 0 : 1);
