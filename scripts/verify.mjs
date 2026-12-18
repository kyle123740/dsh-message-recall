import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import * as dshLlm from "@deepseek-ai/dsh-llm";
import * as sessMod from "@deepseek-ai/dsh-session";
import { apply, applyRecall, foldSurfaceNodes, guardBlankUserMessages, handleRecallRequest, isAllowedOrigin, isAssistantEditCarrier, isAssistantEditMessage, isBlankContent, isEditCarrier, isLegacyTombstone, isRerollCarrier, isRerollWakeMessage, isUserEditCarrier, migrateLegacyTombstones, PLACEHOLDER_TEXT, REROLL_WAKE_ACTION, rewriteAssistantEditMessages, rewriteRerollWakeMessages } from "../lib/main.js";

const { SessionId } = sessMod;
const { createAssistantMessage, createSystemMessage, createToolResultMessage, createUserMessage } = dshLlm;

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
const SESSION_VERSION = sessMod.SESSION_FORMAT_VERSION ?? 4;

function createSession(id, events = [], meta) {
	if (typeof Session.create === "function") return Session.create(id, events, meta);
	const header = meta ?? { version: SESSION_VERSION, id, createdAt: Date.now(), cwd: process.cwd(), isSeeded: false };
	const data = new ArraySessionData({ header, events: [...events], inheritedEventCount: 0 }, undefined);
	return Session.fromData(data, { mode: events.length > 0 ? "restore" : "create" });
}

/** Minimal assertion helper: collect failures, print a summary, exit non-zero. */
const failures = [];
function check(label, condition, detail) {
	if (condition) console.log(`  ok   ${label}`);
	else {
		failures.push(label);
		console.log(`  FAIL ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
	}
}
function expectThrow(label, action, code) {
	try {
		action();
		failures.push(label);
		console.log(`  FAIL ${label} — expected throw ${code}, got none`);
	} catch (error) {
		check(`${label} (${error.code})`, error.code === code, { message: error.message, code: error.code });
	}
}

/** The prose of a derived message list, for content-presence assertions. */
function prose(messages) {
	return messages.map((message) => (message.content ?? [])
		.filter((block) => block?.type === "text")
		.map((block) => block.text)
		.join("|")).join(" || ");
}

/**
 * One Session with two Turns:
 *   node 0 system | T1: prompt, step1 (assistant tool-call + tool/result), step2 final
 *   answer | T2: prompt + answer.
 */
function buildSession() {
	const session = createSession(SessionId("session-verify"));
	session.append("system/message", { turn: 0, step: 0, message: createSystemMessage("你是助手。", "verify") }, { surfaceOp: "append" });

	session.append("turn/start", { turn: 1 });
	const first = session.append("user/message", createUserMessage({
		content: [{ type: "text", text: "第一条提问" }],
		source: { kind: "user" },
	}), { surfaceOp: "append" });
	const stepCall = session.append("assistant/message", {
		turn: 1,
		step: 1,
		message: createAssistantMessage({
			content: [{ type: "tool-call", id: "call-1", name: "demo", arguments: "{}" }],
			source: { provider: "p", model: "m" },
		}),
		stream: [],
	}, { surfaceOp: "append" });
	const tool = session.append("tool/result", {
		turn: 1,
		step: 1,
		message: createToolResultMessage({ callId: "call-1", content: [{ type: "text", text: "工具结果正文" }], isError: false }),
	}, { surfaceOp: "append", sourceEventSeqs: [stepCall.seq] });
	const answer = session.append("assistant/message", {
		turn: 1,
		step: 2,
		message: createAssistantMessage({
			content: [{ type: "text", text: "第一条最终回答" }],
			source: { provider: "p", model: "m" },
		}),
		stream: [],
	}, { surfaceOp: "append" });
	session.append("turn/end", { turn: 1, reason: { kind: "completed" } });

	session.append("turn/start", { turn: 2 });
	const second = session.append("user/message", createUserMessage({
		content: [{ type: "text", text: "第二条提问" }],
		source: { kind: "user" },
	}), { surfaceOp: "append" });
	const answer2 = session.append("assistant/message", {
		turn: 2,
		step: 1,
		message: createAssistantMessage({
			content: [{ type: "text", text: "第二条最终回答" }],
			source: { provider: "p", model: "m" },
		}),
		stream: [],
	}, { surfaceOp: "append" });
	session.append("turn/end", { turn: 2, reason: { kind: "completed" } });

	return { session, first, second, stepCall, tool, answer, answer2 };
}

console.log("== baseline ==");
const world = buildSession();
const { session, first, second, stepCall, tool, answer, answer2 } = world;
const nodes = [...session.surface.nodes];
console.log(`surface nodes: ${JSON.stringify(nodes)}  derived: ${session.deriveMessages().length}`);
check("surface holds the 7 message nodes", nodes.length === 7, nodes);
check("baseline prose carries both prompts", prose(session.deriveMessages()).includes("第一条提问"));

console.log("== recall one user message (with its AI reply by default) ==");
const recall = applyRecall(session, { action: "recall", seq: first.seq });
check("turn resolved from the log", recall.turn === 1, recall.turn);
check("prompt and its reply steps were all shadowed", recall.removed.length === 4 && recall.removed[0] === first.seq && recall.removed.includes(stepCall.seq) && recall.removed.includes(tool.seq) && recall.removed.includes(answer.seq), recall.removed);
check("kinds labelled", recall.kinds.join(",") === "user,assistant,tool,assistant", recall.kinds);
let text = prose(session.deriveMessages());
check("recalled prompt and its reply left the model context", !text.includes("第一条提问") && !text.includes("工具结果正文") && !text.includes("第一条最终回答"), text);
check("later turns survive the recall", text.includes("第二条提问") && text.includes("第二条最终回答"), text);
check("preview recovered the original text", recall.preview === "第一条提问", recall.preview);

console.log("== delete an assistant step (its call + tool result together) ==");
const step = buildSession();
const stepDelete = applyRecall(step.session, { action: "delete", messageId: String(step.stepCall.data.message.id) });
check("step span covers the call and its tool result", stepDelete.removed.length === 2, stepDelete.removed);
check("step kinds", stepDelete.kinds.join(",") === "assistant,tool", stepDelete.kinds);
const stepText = prose(step.session.deriveMessages());
check("the step left the context", !stepText.includes("工具结果正文"), stepText);
check("the final answer of the turn stays", stepText.includes("第一条最终回答"), stepText);

console.log("== deleting the tool result resolves the same step ==");
const up = buildSession();
const fromTool = applyRecall(up.session, { action: "delete", seq: up.tool.seq });
check("the tool row removed its owning assistant too", fromTool.removed.length === 2, fromTool.removed);

console.log("== deleting the turn's final answer removes only that message ==");
const single = buildSession();
const only = applyRecall(single.session, { action: "delete", seq: single.answer.seq });
check("final answer removed alone", only.removed.length === 1, only.removed);

console.log("== deleteFrom truncates the tail ==");
const tail = buildSession();
const truncated = applyRecall(tail.session, { action: "deleteFrom", seq: tail.second.seq });
check("everything from the second prompt on is gone", truncated.removed.length === 2, truncated.removed);
const tailText = prose(tail.session.deriveMessages());
check("turn 2 content is gone", !tailText.includes("第二条"), tailText);
check("turn 1 content is intact", tailText.includes("第一条提问") && tailText.includes("第一条最终回答"), tailText);

console.log("== a recalled message can be recalled again (new prompt lands after it) ==");
session.append("turn/start", { turn: 3 });
const third = session.append("user/message", createUserMessage({
	content: [{ type: "text", text: "第三条提问" }],
	source: { kind: "user" },
}), { surfaceOp: "append" });
const again = applyRecall(session, { action: "recall", seq: third.seq });
check("later prompt recalled", again.removed.length === 1, again.removed);

console.log("== guards ==");
expectThrow("recall of an assistant message", () => applyRecall(session, { action: "recall", messageId: String(answer2.data.message.id) }), "NOT_A_USER_MESSAGE");
expectThrow("recall of an already recalled message", () => applyRecall(session, { action: "recall", seq: first.seq }), "TARGET_NOT_FOUND");
expectThrow("recall of the system prompt", () => applyRecall(session, { action: "recall", seq: nodes[0] }), "NOT_DELETABLE");
expectThrow("unknown seq", () => applyRecall(session, { action: "delete", seq: 9999 }), "TARGET_NOT_FOUND");
expectThrow("unknown messageId", () => applyRecall(session, { action: "delete", messageId: "msg-none" }), "TARGET_NOT_FOUND");
expectThrow("deleteFrom cannot eat the system prompt", () => applyRecall(session, { action: "deleteFrom", seq: nodes[0] }), "NOT_DELETABLE");
expectThrow("missing target", () => applyRecall(session, { action: "delete" }), "INVALID_REQUEST");
expectThrow("unknown action", () => applyRecall(session, { action: "nuke", seq: 1 }), "INVALID_REQUEST");

console.log("== reload safety: replaying the log matches the live surface ==");
for (const candidate of [session, step.session, up.session, single.session, tail.session]) {
	const events = candidate.snapshotEvents();
	let folded;
	try {
		folded = foldSurface(events);
	} catch (error) {
		failures.push("foldSurface threw");
		console.log(`  FAIL foldSurface threw — ${error.message}`);
		continue;
	}
	check(`replay equals live surface (${candidate.id})`, JSON.stringify(folded.nodes) === JSON.stringify([...candidate.surface.nodes]), {
		folded: folded.nodes,
		live: [...candidate.surface.nodes],
	});
	try {
		const reopened = createSession(SessionId("session-reopen"), events);
		reopened.deriveMessages();
		check(`reopen + derive (${candidate.id})`, true);
	} catch (error) {
		failures.push("reopen threw");
		console.log(`  FAIL reopen threw — ${error.message}`);
	}
}

console.log("== provider encoding: no tombstone may reach the model as empty content ==");
// A tombstone used to be `content: []`, on the assumption that the provider
// adapter skips empty user messages. The pi-ai adapter does NOT: it forwards
// every non-system/assistant/tool message verbatim (`textOnlyContext` in
// @deepseek-ai/dsh-llm-pi-ai), so the tombstone reaches the wire as
// `content: ""`. Strict OpenAI-compatible gateways then reject the whole
// request — SenseAudio answers HTTP 400 `messages: Validation error: message
// content cannot be empty` (and `message content parts cannot be empty` for
// `[]`). DeepSeek/TokenRhythm tolerate it, which is why the empty shape only
// surfaced on other routes. The tombstone must therefore carry a non-empty
// placeholder; hiding is keyed on `source.producer` + the replace range, not
// on this text.
const emptyWire = session.deriveMessages().filter((message) => message.role === "user" && message.content.length === 0);
check("no user message projects empty content", emptyWire.length === 0, emptyWire.length);
const tombstoneWire = session.deriveMessages().filter((message) => message.role === "user" && message.content.some((block) => block.type === "text" && block.text.length > 0));
check("tombstones project a non-empty placeholder", tombstoneWire.length >= 2, tombstoneWire.length);

console.log("== mount: apply() keeps the HTTP route registered ==");
// Mirrors cordis `Scope.effect(execute)`: the argument is the SETUP function and
// whatever it returns is collected as the teardown disposer. Handing cordis the
// disposer itself (the bug this check pins down) unregisters the route at boot.
const routes = new Map();
const disposers = [];
let disposed = 0;
const stubCtx = {
	get: (name) => (name === "webServer"
		? {
			register(route) {
				routes.set(route.path, route);
				return () => {
					disposed += 1;
					routes.delete(route.path);
				};
			},
		}
		: undefined),
	effect: (execute) => {
		if (typeof execute !== "function") throw new TypeError("Invalid effect");
		const result = execute();
		if (typeof result === "function") disposers.push(result);
	},
};
apply(stubCtx);
check("route registered on mount", routes.has("/dsh-message-recall"), [...routes.keys()]);
check("route survived the effect wiring (not disposed at boot)", disposed === 0, disposed);
for (const release of disposers) release();
check("teardown releases the route", disposed === 1 && !routes.has("/dsh-message-recall"), disposed);

console.log("== legacy repair: an empty tombstone must not survive on the surface ==");

/** The same Session plus one tombstone written in the old `content: []` shape. */
function buildLegacyWorld() {
	const world = buildSession();
	const victim = world.session.append("user/message", createUserMessage({
		content: [{ type: "text", text: "旧版删掉的提问" }],
		source: { kind: "user" },
	}), { surfaceOp: "append" });
	const legacyTomb = world.session.append("user/message", createUserMessage({
		content: [],
		source: { kind: "user", producer: "message-recall", action: "delete", removed: [victim.seq], kinds: ["user"], turn: 2, preview: "旧版删掉的提问", truncated: false },
	}), { surfaceOp: { op: "replace", startSeq: victim.seq, endSeq: victim.seq }, sourceEventSeqs: [victim.seq] });
	return { ...world, victim, legacyTomb };
}

{
	const w = buildLegacyWorld();
	check("the legacy tombstone sits on the surface", [...w.session.surface.nodes].includes(w.legacyTomb.seq), [...w.session.surface.nodes]);
	check("the legacy shape really projects an empty user message", w.session.deriveMessages().some((message) => message.role === "user" && message.content.length === 0));
	check("isLegacyTombstone flags it", isLegacyTombstone(w.session.snapshotEvents().find((event) => event.seq === w.legacyTomb.seq)));
	const count = migrateLegacyTombstones(w.session);
	check("migrate repairs exactly the legacy tombstone", count === 1, count);
	check("no empty user message survives the repair", w.session.deriveMessages().every((message) => message.content.length > 0));
	const repair = w.session.snapshotEvents().at(-1);
	check("the repair shadows the legacy node", repair.surfaceOp?.startSeq === w.legacyTomb.seq && repair.data.source.migratedFrom === w.legacyTomb.seq, repair.surfaceOp);
	check("the repair keeps the legacy removed list", JSON.stringify(repair.data.source.removed) === JSON.stringify([w.victim.seq]), repair.data.source);
	check("the deleted text stays out of the model history", !prose(w.session.deriveMessages()).includes("旧版删掉的提问"));
	check("migrate is idempotent", migrateLegacyTombstones(w.session) === 0);
	const reopened = createSession(SessionId("session-legacy-replay"), w.session.snapshotEvents());
	check("replay lands on the same surface", JSON.stringify([...reopened.surface.nodes]) === JSON.stringify([...w.session.surface.nodes]), [...reopened.surface.nodes]);
	check("replayed history carries no empty user message", reopened.deriveMessages().every((message) => message.content.length > 0));
}

console.log("== pre-step guard: a blank user message must never leave the process ==");
check("isBlankContent: []", isBlankContent([]));
check("isBlankContent: ''", isBlankContent(""));
check("isBlankContent: [text '']", isBlankContent([{ type: "text", text: "" }]));
check("real text is not blank", !isBlankContent([{ type: "text", text: "你好" }]));
check("whitespace counts as content", !isBlankContent([{ type: "text", text: " " }]));
check("an image block counts as content", !isBlankContent([{ type: "image", attachment: {} }]));
{
	const input = [
		{ role: "system", content: [{ type: "text", text: "sys" }] },
		{ role: "user", content: [] },
		{ role: "assistant", content: [] },
		{ role: "tool", content: [] },
		{ role: "user", content: [{ type: "text", text: "hi" }] },
	];
	const guarded = guardBlankUserMessages(input);
	check("guard patches exactly the blank user message", guarded.count === 1, guarded.count);
	check("the patched message carries the placeholder", guarded.messages[1].content[0].text === PLACEHOLDER_TEXT, guarded.messages[1]);
	check("assistant and tool messages are left alone", guarded.messages[2].content.length === 0 && guarded.messages[3].content.length === 0);
	check("untouched messages pass through by reference", guarded.messages[0] === input[0] && guarded.messages[4] === input[4]);
}
{
	const listeners = [];
	const guardCtx = {
		get: () => undefined,
		effect: () => { },
		on: (event, listener, options) => { listeners.push({ event, listener, options }); },
		logger: { warn: () => { } },
	};
	apply(guardCtx);
	check("registers the pre-step guard", listeners.some((entry) => entry.event === "agent/pre-step"), listeners.map((entry) => entry.event));
	const entry = listeners.find((x) => x.event === "agent/pre-step");
	check("runs after the default decision (waterfall)", entry.options?.prepend === false, entry.options);
	const blank = { kind: "proceed", messages: [{ role: "user", content: [] }] };
	const patched = await entry.listener({ signal: new AbortController().signal, messages: blank.messages }, async () => blank);
	check("the listener patches the blank message", patched.messages[0].content[0].text === PLACEHOLDER_TEXT, patched);
	const clean = { kind: "proceed", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] };
	check("a clean decision comes back identical", await entry.listener({ signal: new AbortController().signal, messages: clean.messages }, async () => clean) === clean);
	const rejected = { kind: "reject", reason: "busy" };
	check("a rejected decision is not rewritten", await entry.listener({ signal: new AbortController().signal, messages: [] }, async () => rejected) === rejected);
	const aborted = new AbortController();
	aborted.abort();
	const stale = { kind: "proceed", messages: [{ role: "user", content: [] }] };
	check("an aborted step is left alone", await entry.listener({ signal: aborted.signal, messages: stale.messages }, async () => stale) === stale);
	const disabledListeners = [];
	apply({
		get: () => undefined,
		effect: () => { },
		on: (event, listener) => { disabledListeners.push({ event, listener }); },
	}, { emptyContentGuard: false });
	check("emptyContentGuard:false skips agent/created migration", !disabledListeners.some((x) => x.event === "agent/created"), disabledListeners.map((x) => x.event));
	const disabledPreStep = disabledListeners.find((x) => x.event === "agent/pre-step");
	const unpatchedBlank = { kind: "proceed", messages: [{ role: "user", content: [] }] };
	check("emptyContentGuard:false leaves blank user messages untouched", await disabledPreStep.listener({ signal: new AbortController().signal, messages: unpatchedBlank.messages }, async () => unpatchedBlank) === unpatchedBlank);
	const wakeOnly = {
		kind: "enter",
		messages: [{ role: "user", content: [{ type: "text", text: PLACEHOLDER_TEXT }], source: { kind: "user", producer: "message-recall", action: REROLL_WAKE_ACTION } }],
	};
	const wakeRewritten = await disabledPreStep.listener({ signal: new AbortController().signal, messages: wakeOnly.messages }, async () => wakeOnly);
	check("reroll-wake still rewrites to runtime-context when emptyContentGuard is false", wakeRewritten.messages[0].source.kind === "runtime-context", wakeRewritten.messages);
}

console.log("== HTTP end to end (mock req/res against a live Session) ==");

function mockRequest(body, method = "POST", type = "application/json") {
	const stream = Readable.from(method === "GET" ? [] : [JSON.stringify(body)]);
	stream.method = method;
	stream.headers = { "content-type": type };
	return stream;
}

function mockResponse() {
	return {
		status: 0,
		headers: null,
		body: "",
		writeHead(status, headers) {
			this.status = status;
			this.headers = headers;
		},
		end(value) {
			this.body = value ?? "";
		},
	};
}

const live = buildSession();
const mockAgent = {
	session: live.session,
	runMaintenance: async (task) => await task(new AbortController().signal),
};
const httpCtx = {
	get: (name) => {
		if (name === "agents") return { get: () => mockAgent };
		if (name === "sessions") return { get: (id) => (id === live.session.id ? live.session : undefined), flush: async () => {} };
		return undefined;
	},
};

const okResponse = mockResponse();
await handleRecallRequest(httpCtx, mockRequest({ sessionId: "session-verify", action: "recall", seq: live.first.seq }), okResponse);
check("HTTP 200 on a successful recall", okResponse.status === 200, okResponse.status);
const okBody = JSON.parse(okResponse.body);
check("envelope carries the removed seqs", okBody.ok === true && okBody.value.removed.includes(live.first.seq), okBody);
const afterRecall = prose(live.session.deriveMessages());
check("the recalled prompt really left the derived history", !afterRecall.includes("第一条提问"), afterRecall);

const busyResponse = mockResponse();
await handleRecallRequest(httpCtx, mockRequest({ sessionId: "session-verify", action: "recall", seq: live.first.seq }), busyResponse);
check("a second recall answers 409", busyResponse.status === 409, busyResponse.status);
check("the error code round-trips for the Client", JSON.parse(busyResponse.body).error.code === "TARGET_NOT_FOUND", busyResponse.body);

// A Session holding a legacy empty tombstone must answer strict providers again,
// both on request (`migrate`) and as a side effect of any normal operation.
function legacyCtxOf(world) {
	const agent = { session: world.session, runMaintenance: async (task) => await task(new AbortController().signal) };
	return {
		get: (name) => {
			if (name === "agents") return { get: () => agent };
			if (name === "sessions") return { get: (id) => (id === world.session.id ? world.session : undefined), flush: async () => { } };
			return undefined;
		},
	};
}

const migrateWorld = buildLegacyWorld();
const migrateResponse = mockResponse();
await handleRecallRequest(legacyCtxOf(migrateWorld), mockRequest({ sessionId: "session-verify", action: "migrate" }), migrateResponse);
check("HTTP 200 on migrate, which needs no target", migrateResponse.status === 200, migrateResponse.body);
check("migrate reports what it repaired", JSON.parse(migrateResponse.body).value.migrated === 1, migrateResponse.body);
check("the migrated Session is clean for strict providers", migrateWorld.session.deriveMessages().every((message) => message.content.length > 0));
const remigrateResponse = mockResponse();
await handleRecallRequest(legacyCtxOf(migrateWorld), mockRequest({ sessionId: "session-verify", action: "migrate" }), remigrateResponse);
check("a second migrate repairs nothing", JSON.parse(remigrateResponse.body).value.migrated === 0, remigrateResponse.body);

const healWorld = buildLegacyWorld();
const healResponse = mockResponse();
await handleRecallRequest(legacyCtxOf(healWorld), mockRequest({ sessionId: "session-verify", action: "delete", seq: healWorld.second.seq }), healResponse);
check("an ordinary delete also heals legacy tombstones", JSON.parse(healResponse.body).value.migrated === 1, healResponse.body);
check("and leaves no empty user message behind", healWorld.session.deriveMessages().every((message) => message.content.length > 0));

const wrongMethod = mockResponse();
await handleRecallRequest(httpCtx, mockRequest({}, "GET"), wrongMethod);
check("GET answers 405 with Allow: POST", wrongMethod.status === 405 && wrongMethod.headers.allow === "POST", wrongMethod.headers);

const wrongType = mockResponse();
await handleRecallRequest(httpCtx, mockRequest({}, "POST", "text/plain"), wrongType);
check("a non-JSON body answers 415", wrongType.status === 415, wrongType.status);

const noAgentCtx = { get: (name) => (name === "agents" ? { get: () => undefined } : undefined) };
const coldResponse = mockResponse();
await handleRecallRequest(noAgentCtx, mockRequest({ sessionId: "session-cold", action: "delete", seq: 1 }), coldResponse);
check("a Session with no live Agent answers 409 SESSION_NOT_LIVE", coldResponse.status === 409 && JSON.parse(coldResponse.body).error.code === "SESSION_NOT_LIVE", coldResponse.body);

console.log("== the persistence listener's first operation on our event ==");
// @deepseek-ai/dsh-session-persistence-jsonl buffers with structuredClone(event)
// inside its `session/event` listener. A throw there is contained by the store
// ("observer failures are logged and contained"), which would leave the event in
// memory and never on disk — exactly the reported symptom. So clone it here.
{
	const probe = buildSession();
	const tombstone = probe.session.append("user/message", createUserMessage({
		content: [{ type: "text", text: PLACEHOLDER_TEXT }],
		source: { kind: "user", producer: "message-recall", action: "delete", removed: [probe.first.seq], kinds: ["user"], turn: 1, preview: "第一条提问", truncated: false },
	}), { surfaceOp: { op: "replace", startSeq: probe.first.seq, endSeq: probe.first.seq }, sourceEventSeqs: [probe.first.seq] });
	let cloneError;
	try {
		structuredClone(tombstone);
	} catch (error) {
		cloneError = error;
	}
	check("structuredClone(tombstoneEvent) does not throw", cloneError === undefined, cloneError === undefined ? undefined : String(cloneError));

	let jsonError;
	try {
		const text = JSON.stringify(tombstone);
		const back = JSON.parse(text);
		check("the tombstone survives JSON and keeps its surfaceOp", back.surfaceOp?.op === "replace" && back.data?.source?.removed?.[0] === probe.first.seq, back.surfaceOp);
	} catch (error) {
		jsonError = error;
		check("the tombstone survives JSON", false, String(jsonError));
	}

	// Control: a plain append event from the same session, cloned the same way.
	let controlError;
	try {
		structuredClone(probe.session.snapshotEvents().find((event) => event.type === "user/message"));
	} catch (error) {
		controlError = error;
	}
	check("structuredClone(plain user/message) does not throw either", controlError === undefined, String(controlError));

	// The tombstone's own data shape, for the record.
	const source = tombstone.data.source;
	check("tombstone source keys are plain data", Object.values(source).every((value) => value === null || ["string", "number", "boolean", "object"].includes(typeof value)), Object.keys(source));
}

console.log("== deleteFrom step alignment & tombstone guard ==");
{
	const w = buildSession();
	const res = applyRecall(w.session, { action: "deleteFrom", seq: w.tool.seq });
	check("deleteFrom on tool/result aligns back to owning assistant call", res.removed[0] === w.stepCall.seq && res.removed.includes(w.tool.seq), res.removed);
	const derived = w.session.deriveMessages();
	check("no dangling tool-call message survives deleteFrom", derived.every((m) => m.role !== "assistant" || !(m.content ?? []).some((b) => b?.type === "tool-call")), derived);
	expectThrow("deleteFrom on an already recalled/deleted tombstone fails", () => applyRecall(w.session, { action: "deleteFrom", seq: res.seq }), "TARGET_NOT_FOUND");
}

console.log("== migrateLegacyTombstones preserves originalAction and uses action:migrate ==");
{
	const w = buildSession();
	const victim = w.session.append("user/message", createUserMessage({ content: [{ type: "text", text: "旧截断" }], source: { kind: "user" } }), { surfaceOp: "append" });
	w.session.append("user/message", createUserMessage({
		content: [],
		source: { kind: "user", producer: "message-recall", action: "deleteFrom", removed: [victim.seq], kinds: ["user"], turn: 2, preview: "旧截断", truncated: false },
	}), { surfaceOp: { op: "replace", startSeq: victim.seq, endSeq: victim.seq }, sourceEventSeqs: [victim.seq] });
	const count = migrateLegacyTombstones(w.session);
	const repaired = w.session.snapshotEvents().at(-1);
	check("legacy deleteFrom migrated to action:migrate", count === 1 && repaired.data.source.action === "migrate" && repaired.data.source.originalAction === "deleteFrom", repaired.data.source);
}

console.log("== agent/created auto-migrates legacy tombstones & isolates errors ==");
{
	const w = buildLegacyWorld();
	let flushed = 0;
	const createdListeners = [];
	const warns = [];
	const acCtx = {
		get: (n) => (n === "sessions" ? { flush: async () => { flushed += 1; } } : undefined),
		effect: () => {},
		on: (event, listener) => {
			if (event === "agent/created") createdListeners.push(listener);
		},
		logger: { info: () => {}, warn: (...args) => warns.push(args) },
	};
	apply(acCtx);
	check("registers agent/created listener", createdListeners.length === 1, createdListeners.length);
	await createdListeners[0]({ agent: { session: w.session }, signal: new AbortController().signal });
	check("agent/created migrated legacy tombstone and flushed", flushed === 1 && w.session.deriveMessages().every((m) => m.content.length > 0), flushed);
	let threw = false;
	try {
		await createdListeners[0]({ agent: { session: { snapshotEvents: () => { throw new Error("corrupt"); } } }, signal: new AbortController().signal });
	} catch {
		threw = true;
	}
	check("agent/created swallows migration failure so agent startup never blocks", !threw && warns.length === 1, { threw, warns: warns.length });
}

console.log("== runUnderMaintenance distinguishes busy lock (423) from internal error (500) ==");
{
	const w = buildSession();
	const busyAgent = {
		session: w.session,
		runMaintenance: async () => { throw new Error("agent already has active work"); },
	};
	const busyCtx = {
		get: (n) => (n === "agents" ? { get: () => busyAgent } : n === "sessions" ? { get: () => w.session, flush: async () => {} } : undefined),
	};
	const busyRes = mockResponse();
	await handleRecallRequest(busyCtx, mockRequest({ sessionId: "session-verify", action: "delete", seq: w.first.seq }), busyRes);
	check("active lock failure answers 423 AGENT_BUSY", busyRes.status === 423 && JSON.parse(busyRes.body).error.code === "AGENT_BUSY", busyRes);

	const flushFailAgent = {
		session: w.session,
		runMaintenance: async (task) => await task(new AbortController().signal),
	};
	const errorsLogged = [];
	const failCtx = {
		get: (n) => (n === "agents" ? { get: () => flushFailAgent } : n === "sessions" ? { get: () => w.session, flush: async () => { throw new Error("disk full"); } } : undefined),
		logger: { error: (...args) => errorsLogged.push(args) },
	};
	const failRes = mockResponse();
	await handleRecallRequest(failCtx, mockRequest({ sessionId: "session-verify", action: "delete", seq: w.first.seq }), failRes);
	check("flush failure answers 500 INTERNAL and logs error", failRes.status === 500 && JSON.parse(failRes.body).error.code === "INTERNAL" && errorsLogged.length === 1, { status: failRes.status, body: failRes.body, logged: errorsLogged.length });
}

console.log("== inspectSession cold/live paths & foldSurfaceNodes ==");
{
	const w = buildLegacyWorld();
	const events = w.session.snapshotEvents();
	check("foldSurfaceNodes matches dsh-session foldSurface", JSON.stringify(foldSurfaceNodes(events)) === JSON.stringify(foldSurface(events).nodes));
	const coldCtx = {
		get: (n) => (n === "sessionQuery" ? { readSession: async () => ({ events }) } : undefined),
	};
	const coldInspect = mockResponse();
	await handleRecallRequest(coldCtx, mockRequest({ sessionId: "session-cold", action: "inspect" }), coldInspect);
	const coldBody = JSON.parse(coldInspect.body);
	check("cold inspect exposes producer, onSurface, legacyOnSurface", coldInspect.status === 200 && coldBody.value.tombstones[0].producer === "message-recall" && coldBody.value.tombstones[0].onSurface === true && coldBody.value.tombstones[0].legacyOnSurface === true, coldBody.value?.tombstones);
}

console.log("== HTTP origin & input guards ==");
{
	const evilReq = mockRequest({ sessionId: "session-verify", action: "inspect" });
	evilReq.headers.origin = "https://evil.example";
	evilReq.headers.host = "127.0.0.1:19387";
	const evilRes = mockResponse();
	await handleRecallRequest(httpCtx, evilReq, evilRes);
	check("cross-origin request answers 403 FORBIDDEN", evilRes.status === 403 && JSON.parse(evilRes.body).error.code === "FORBIDDEN", evilRes);

	const localReq = mockRequest({ sessionId: "session-verify", action: "inspect" });
	localReq.headers.origin = "http://127.0.0.1:19387";
	localReq.headers.host = "127.0.0.1:19387";
	check("loopback origin allowed", isAllowedOrigin(localReq) === true);

	const badAction = mockResponse();
	await handleRecallRequest(httpCtx, mockRequest({ sessionId: "session-verify", action: "nuke", seq: 1 }), badAction);
	check("unknown HTTP action answers 400 INVALID_REQUEST", badAction.status === 400 && JSON.parse(badAction.body).error.code === "INVALID_REQUEST", badAction);
}

console.log("== reroll: in-place regeneration without tombstone noise ==");
{
	const rw = buildSession();
	const r1 = applyRecall(rw.session, { action: "reroll", seq: rw.answer2.seq });
	check("reroll anchors on turn 2 prompt and removes only answer2", r1.rerollPromptSeq === rw.second.seq && r1.removed.length === 1 && r1.removed[0] === rw.answer2.seq, r1);
	const derived1 = prose(rw.session.deriveMessages());
	check("reroll keeps original prompt and removes placeholder noise", derived1.includes("第二条提问") && !derived1.includes("第二条最终回答") && !derived1.includes(PLACEHOLDER_TEXT), derived1);
	const carrier1 = rw.session.snapshotEvents().find((e) => e.seq === r1.seq);
	check("reroll carrier recognised", isRerollCarrier(carrier1) === true);

	// Append a second generated reply and reroll a second time.
	rw.session.append("turn/start", { turn: 3 });
	const gen2 = rw.session.append("assistant/message", {
		turn: 3,
		step: 1,
		message: createAssistantMessage({ content: [{ type: "text", text: "重生成回答2" }], source: { provider: "p", model: "m" } }),
		stream: [],
	}, { surfaceOp: "append" });
	rw.session.append("turn/end", { turn: 3, reason: { kind: "completed" } });
	const r2 = applyRecall(rw.session, { action: "reroll", seq: gen2.seq });
	check("consecutive reroll preserves original rerollPromptSeq", r2.rerollPromptSeq === rw.second.seq && r2.removed.includes(gen2.seq), r2);
	const derived2 = prose(rw.session.deriveMessages());
	check("consecutive reroll keeps original prompt and drops gen2", derived2.includes("第二条提问") && !derived2.includes("重生成回答2"), derived2);

	// After reroll, recalling the original prompt seq locates the carrier and hides the original prompt too.
	const afterRecall = applyRecall(rw.session, { action: "recall", seq: rw.second.seq });
	check("recall after reroll locates carrier and includes original prompt seq", afterRecall.removed.includes(rw.second.seq) && !prose(rw.session.deriveMessages()).includes("第二条提问"), afterRecall);

	// Reroll from a middle turn assistant/tool step truncates trailing turns and cleans the whole step.
	const mw = buildSession();
	const rMid = applyRecall(mw.session, { action: "reroll", seq: mw.tool.seq });
	check("reroll from tool/result removes tool step + trailing turn", rMid.rerollPromptSeq === mw.first.seq && rMid.removed.includes(mw.stepCall.seq) && rMid.removed.includes(mw.tool.seq) && rMid.removed.includes(mw.answer2.seq), rMid);
	const derivedMid = prose(mw.session.deriveMessages());
	check("middle-turn reroll keeps first prompt and drops trailing turns", derivedMid.includes("第一条提问") && !derivedMid.includes("第二条提问") && !derivedMid.includes("工具结果正文"), derivedMid);

	expectThrow("reroll on a user message rejects", () => applyRecall(buildSession().session, { action: "reroll", seq: 2 }), "NOT_AN_ASSISTANT_MESSAGE");

	// End-to-end HTTP reroll pushes a wakeup message via agent.followup and pre-step rewrites it to runtime-context.
	const hw = buildSession();
	const followups = [];
	const hwAgent = {
		session: hw.session,
		runMaintenance: async (task) => await task(new AbortController().signal),
		followup: (msg) => followups.push(msg),
	};
	const hwCtx = {
		get: (n) => (n === "agents" ? { get: () => hwAgent } : n === "sessions" ? { get: () => hw.session, flush: async () => {} } : undefined),
	};
	const rerollRes = mockResponse();
	await handleRecallRequest(hwCtx, mockRequest({ sessionId: "session-verify", action: "reroll", seq: hw.answer2.seq }), rerollRes);
	check("HTTP reroll answers 200 and queues reroll-wake followup", rerollRes.status === 200 && followups.length === 1 && isRerollWakeMessage(followups[0]), { status: rerollRes.status, followups });
	const rewritten = rewriteRerollWakeMessages(followups);
	check("rewriteRerollWakeMessages converts wake message to runtime-context", rewritten.count === 1 && rewritten.messages[0].source.kind === "runtime-context", rewritten);
}

console.log("== recall with reply: opt-out, steering boundary, deleted-step, reroll+reply & HTTP ==");
{
	// 1. includeReply: false keeps AI reply
	const optOut = buildSession();
	const rOnly = applyRecall(optOut.session, { action: "recall", seq: optOut.first.seq, includeReply: false });
	check("includeReply:false shadows only the prompt", rOnly.removed.length === 1 && rOnly.removed[0] === optOut.first.seq, rOnly.removed);
	check("includeReply:false keeps the assistant answer", prose(optOut.session.deriveMessages()).includes("第一条最终回答"));

	// 2. user prompt without a reply removes only itself
	const noReply = buildSession();
	noReply.session.append("turn/start", { turn: 3 });
	const pending = noReply.session.append("user/message", createUserMessage({ content: [{ type: "text", text: "刚发出去还没回" }], source: { kind: "user" } }), { surfaceOp: "append" });
	noReply.session.append("turn/end", { turn: 3, reason: { kind: "completed" } });
	const rPending = applyRecall(noReply.session, { action: "recall", seq: pending.seq });
	check("prompt without reply removes only itself", rPending.removed.length === 1 && rPending.removed[0] === pending.seq, rPending.removed);

	// 3. steering user message inside the same turn stops the linked recall
	const st = createSession(SessionId("session-steering"));
	st.append("system/message", { turn: 0, step: 0, message: createSystemMessage("sys", "verify") }, { surfaceOp: "append" });
	st.append("turn/start", { turn: 1 });
	const p1 = st.append("user/message", createUserMessage({ content: [{ type: "text", text: "原始问题" }], source: { kind: "user" } }), { surfaceOp: "append" });
	const a1 = st.append("assistant/message", { turn: 1, step: 1, message: createAssistantMessage({ content: [{ type: "text", text: "前置回复" }], source: { provider: "p", model: "m" } }), stream: [] }, { surfaceOp: "append" });
	const steer = st.append("user/message", createUserMessage({ content: [{ type: "text", text: "中途插话" }], source: { kind: "user" } }), { surfaceOp: "append" });
	const a2 = st.append("assistant/message", { turn: 1, step: 2, message: createAssistantMessage({ content: [{ type: "text", text: "插话后回复" }], source: { provider: "p", model: "m" } }), stream: [] }, { surfaceOp: "append" });
	st.append("turn/end", { turn: 1, reason: { kind: "completed" } });
	const rSteer = applyRecall(st, { action: "recall", seq: p1.seq });
	const stText = prose(st.deriveMessages());
	check("recall stops before mid-turn steering prompt", rSteer.removed.length === 2 && rSteer.removed.includes(p1.seq) && rSteer.removed.includes(a1.seq) && !rSteer.removed.includes(steer.seq), rSteer.removed);
	check("steering prompt and its reply survive", stText.includes("中途插话") && stText.includes("插话后回复") && !stText.includes("原始问题") && !stText.includes("前置回复"), stText);

	// 4. deleted assistant step inside same turn does not block absorbing final answer; deleted user prompt in next turn blocks crossing
	const gap = buildSession();
	applyRecall(gap.session, { action: "delete", seq: gap.stepCall.seq });
	applyRecall(gap.session, { action: "delete", seq: gap.second.seq });
	const rGap = applyRecall(gap.session, { action: "recall", seq: gap.first.seq });
	const gapText = prose(gap.session.deriveMessages());
	check("recall absorbs same-turn reply after a deleted assistant step", rGap.removed.includes(gap.first.seq) && rGap.removed.includes(gap.answer.seq), rGap.removed);
	check("recall stops before next turn user-deletion tombstone and keeps answer2", !rGap.removed.includes(gap.answer2.seq) && gapText.includes("第二条最终回答"), { removed: rGap.removed, gapText });

	// 5. reroll followed by a generated reply in a new turn, then recall removes both carrier and new reply + records turns
	const rr = buildSession();
	applyRecall(rr.session, { action: "reroll", seq: rr.answer2.seq });
	rr.session.append("turn/start", { turn: 3 });
	const rrNewReply = rr.session.append("assistant/message", {
		turn: 3,
		step: 1,
		message: createAssistantMessage({ content: [{ type: "text", text: "重roll后的新回答" }], source: { provider: "p", model: "m" } }),
		stream: [],
	}, { surfaceOp: "append" });
	rr.session.append("turn/end", { turn: 3, reason: { kind: "completed" } });
	const rAfterReroll = applyRecall(rr.session, { action: "recall", seq: rr.second.seq });
	const rrText = prose(rr.session.deriveMessages());
	check("recall after reroll removes prompt, carrier, and new reply across turns", rAfterReroll.removed.includes(rr.second.seq) && rAfterReroll.removed.includes(rrNewReply.seq) && rAfterReroll.turns.includes(2) && rAfterReroll.turns.includes(3), rAfterReroll);
	check("recalled prompt and new reply both left context", !rrText.includes("第二条提问") && !rrText.includes("重roll后的新回答") && rrText.includes("第一条最终回答"), rrText);

	// 6. HTTP includeReply validation & config recallWithReply:false fallback
	const httpRecall = buildSession();
	const mkHttpCtx = (s) => {
		const agent = { session: s, runMaintenance: async (task) => await task(new AbortController().signal) };
		return {
			get: (n) => (n === "agents" ? { get: () => agent } : n === "sessions" ? { get: () => s, flush: async () => {} } : undefined),
		};
	};
	const badFlagRes = mockResponse();
	await handleRecallRequest(mkHttpCtx(httpRecall.session), mockRequest({ sessionId: "session-verify", action: "recall", seq: httpRecall.first.seq, includeReply: "yes" }), badFlagRes);
	check("non-boolean includeReply answers 400 INVALID_REQUEST", badFlagRes.status === 400 && JSON.parse(badFlagRes.body).error.code === "INVALID_REQUEST", badFlagRes);

	const optOutHttpRes = mockResponse();
	await handleRecallRequest(mkHttpCtx(httpRecall.session), mockRequest({ sessionId: "session-verify", action: "recall", seq: httpRecall.first.seq, includeReply: false }), optOutHttpRes);
	check("HTTP includeReply:false recalls only prompt", optOutHttpRes.status === 200 && JSON.parse(optOutHttpRes.body).value.removed.length === 1 && prose(httpRecall.session.deriveMessages()).includes("第一条最终回答"), optOutHttpRes.body);

	const cfgOff = buildSession();
	const cfgOffRes = mockResponse();
	await handleRecallRequest(mkHttpCtx(cfgOff.session), mockRequest({ sessionId: "session-verify", action: "recall", seq: cfgOff.first.seq }), cfgOffRes, { recallWithReply: false });
	check("handleRecallRequest honors config recallWithReply:false default", cfgOffRes.status === 200 && JSON.parse(cfgOffRes.body).value.removed.length === 1 && prose(cfgOff.session.deriveMessages()).includes("第一条最终回答"), cfgOffRes.body);
}

console.log("== edit: user prompts & AI replies in place ==");
{
	// 1. Edit user prompt preserving image block & consecutive edit
	const uw = createSession(SessionId("session-edit-user"));
	uw.append("system/message", { turn: 0, step: 0, message: createSystemMessage("sys", "verify") }, { surfaceOp: "append" });
	uw.append("turn/start", { turn: 1 });
	const uImg = uw.append("user/message", createUserMessage({
		content: [{ type: "image", attachment: { id: "att-1", name: "a.png", mimeType: "image/png" } }, { type: "text", text: "旧提问" }],
		source: { kind: "user" },
	}), { surfaceOp: "append" });
	const a1 = uw.append("assistant/message", {
		turn: 1,
		step: 1,
		message: createAssistantMessage({ content: [{ type: "text", text: "旧回答" }], source: { provider: "p", model: "m" } }),
		stream: [],
	}, { surfaceOp: "append" });
	uw.append("turn/end", { turn: 1, reason: { kind: "completed" } });

	const e1 = applyRecall(uw, { action: "edit", seq: uImg.seq, text: "改后的提问" });
	const e1Event = uw.snapshotEvents().find((ev) => ev.seq === e1.seq);
	check("user edit returns targetKind=user and preserves editedSeq", e1.action === "edit" && e1.targetKind === "user" && e1.editedSeq === uImg.seq, e1);
	check("isEditCarrier / isUserEditCarrier recognise it", isEditCarrier(e1Event) && isUserEditCarrier(e1Event) && !isAssistantEditCarrier(e1Event));
	const u1Derived = uw.deriveMessages();
	check("derived user message uses edited text and keeps image block", prose(u1Derived).includes("改后的提问") && !prose(u1Derived).includes("旧提问") && u1Derived[1].content.some((b) => b.type === "image"), u1Derived[1]);

	// Consecutive edit using original seq still locates the carrier
	const e2 = applyRecall(uw, { action: "edit", seq: uImg.seq, text: "二次修改提问" });
	check("consecutive user edit keeps original editedSeq", e2.editedSeq === uImg.seq && prose(uw.deriveMessages()).includes("二次修改提问") && !prose(uw.deriveMessages()).includes("改后的提问"), e2);

	// Reroll after editing user prompt uses edited text + preserves editedSeq
	const rrAfterEdit = applyRecall(uw, { action: "reroll", seq: a1.seq });
	check("reroll after user edit uses edited prompt and preserves original seq", rrAfterEdit.rerollPromptSeq === uImg.seq && prose(uw.deriveMessages()).includes("二次修改提问") && !prose(uw.deriveMessages()).includes("旧回答"), rrAfterEdit);

	// Edit after reroll updates prompt again and preserves rerollPromptSeq
	const eAfterReroll = applyRecall(uw, { action: "edit", seq: uImg.seq, text: "重roll后再编辑" });
	check("edit after reroll preserves editedSeq and rerollPromptSeq", eAfterReroll.editedSeq === uImg.seq && uw.snapshotEvents().find((ev) => ev.seq === eAfterReroll.seq)?.data?.source?.rerollPromptSeq === uImg.seq && prose(uw.deriveMessages()).includes("重roll后再编辑"), eAfterReroll);

	// 2. Edit AI reply (including step with tool-call + tool/result pairing)
	const aw = buildSession();
	const ae1 = applyRecall(aw.session, { action: "edit", messageId: String(aw.stepCall.data.message.id), text: "修改后的工具前思考说明" });
	const ae1Event = aw.session.snapshotEvents().find((ev) => ev.seq === ae1.seq);
	check("assistant edit by messageId preserves editedSeq and tool-call blocks", ae1.action === "edit" && ae1.targetKind === "assistant" && ae1.editedSeq === aw.stepCall.seq && isAssistantEditCarrier(ae1Event) && ae1Event.data.source.preservedBlocks?.some((b) => b.type === "tool-call" && b.id === "call-1"), ae1Event?.data?.source);

	const derivedWithEdit = aw.session.deriveMessages();
	check("derived surface carries assistant-edit carrier with new text", derivedWithEdit.some((m) => isAssistantEditMessage(m)) && prose(derivedWithEdit).includes("修改后的工具前思考说明") && !prose(derivedWithEdit).includes("第一条最终回答") === false, derivedWithEdit);

	const rewritten = rewriteAssistantEditMessages(derivedWithEdit);
	const rewrittenAssistant = rewritten.messages.find((m) => m.role === "assistant" && m.content.some((b) => b.type === "text" && b.text === "修改后的工具前思考说明"));
	check("rewriteAssistantEditMessages converts carrier to role:assistant with preserved tool-call", rewritten.count === 1 && rewrittenAssistant !== undefined && rewrittenAssistant.content.some((b) => b.type === "tool-call" && b.id === "call-1") && rewrittenAssistant.source.provider === "p" && rewrittenAssistant.source.model === "m", rewrittenAssistant);

	// Consecutive edit on the same assistant message
	const ae2 = applyRecall(aw.session, { action: "edit", seq: aw.stepCall.seq, text: "第二次修改AI步骤" });
	const rewritten2 = rewriteAssistantEditMessages(aw.session.deriveMessages());
	check("consecutive assistant edit keeps editedSeq and tool-call", ae2.editedSeq === aw.stepCall.seq && rewritten2.messages.some((m) => m.role === "assistant" && m.content.some((b) => b.type === "text" && b.text === "第二次修改AI步骤") && m.content.some((b) => b.type === "tool-call")), ae2);

	// Deleting an edited assistant step still resolves its tool/result pair and removes original editedSeq
	const delEditedStep = applyRecall(aw.session, { action: "delete", seq: aw.stepCall.seq });
	check("delete on edited step removes carrier, tool/result, and original stepCall seq", delEditedStep.removed.includes(aw.stepCall.seq) && delEditedStep.removed.includes(aw.tool.seq) && delEditedStep.removed.includes(ae2.seq) && !prose(aw.session.deriveMessages()).includes("第二次修改AI步骤") && !prose(aw.session.deriveMessages()).includes("工具结果正文"), delEditedStep.removed);

	// 3. Edit final answer then linked recall on original user prompt removes both
	const lw = buildSession();
	applyRecall(lw.session, { action: "edit", seq: lw.answer.seq, text: "改过的最终回答" });
	const rEditedTurn = applyRecall(lw.session, { action: "recall", seq: lw.first.seq });
	const lwProse = prose(lw.session.deriveMessages());
	check("linked recall after editing assistant reply removes prompt, step, and edited reply", rEditedTurn.removed.includes(lw.first.seq) && rEditedTurn.removed.includes(lw.answer.seq) && !lwProse.includes("第一条提问") && !lwProse.includes("改过的最终回答"), { removed: rEditedTurn.removed, lwProse });

	// 4. Recall cannot target an assistant-edit carrier
	const rwGuard = buildSession();
	applyRecall(rwGuard.session, { action: "edit", seq: rwGuard.answer.seq, text: "改过的回复" });
	expectThrow("recall rejects edited assistant carrier", () => applyRecall(rwGuard.session, { action: "recall", seq: rwGuard.answer.seq }), "NOT_A_USER_MESSAGE");
	expectThrow("edit rejects system prompt", () => applyRecall(rwGuard.session, { action: "edit", seq: rwGuard.session.surface.nodes[0], text: "hack" }), "NOT_DELETABLE");
	expectThrow("edit rejects tool/result", () => applyRecall(rwGuard.session, { action: "edit", seq: rwGuard.tool.seq, text: "hack" }), "NOT_EDITABLE");
	expectThrow("edit rejects blank text without attachments", () => applyRecall(rwGuard.session, { action: "edit", seq: rwGuard.first.seq, text: "" }), "INVALID_REQUEST");
	expectThrow("edit rejects blank assistant text", () => applyRecall(rwGuard.session, { action: "edit", seq: rwGuard.answer.seq, text: "   " }), "INVALID_REQUEST");

	// 5. llm/stream listener rewrites frozen AgentLoop request and preserves markAgentLoopRequest
	const streamListeners = [];
	const llmStub = {
		streamCalls: [],
		stream(opts) {
			this.streamCalls.push(opts);
			if (!opts.messages.some((m) => isAssistantEditMessage(m))) return ["ok-chunk"];
			return streamListeners[0].listener.call(this, opts, () => ["fallback"]);
		},
	};
	apply({
		get: (n) => (n === "llm" ? llmStub : undefined),
		effect: () => {},
		on: (event, listener, options) => {
			if (event === "llm/stream") streamListeners.push({ listener, options });
		},
	});
	const streamEntry = streamListeners.find((x) => x.options?.prepend === true);
	check("apply registers prepended llm/stream listener", streamEntry !== undefined, streamListeners.length);
	const frozenMessages = Object.freeze(rwGuard.session.deriveMessages().map((m) => Object.freeze(m)));
	const frozenReq = Object.freeze({ provider: "p", model: "m", messages: frozenMessages });
	dshLlm.markAgentLoopRequest?.(frozenReq);
	const streamOut = streamEntry.listener.call(llmStub, frozenReq, () => ["next-direct"]);
	const finalOpts = llmStub.streamCalls.at(-1);
	check("llm/stream rewrites frozen options without throwing and keeps markAgentLoopRequest", Array.isArray(streamOut) && streamOut[0] === "ok-chunk" && finalOpts !== undefined && finalOpts.messages.some((m) => m.role === "assistant" && m.content.some((b) => b.text === "改过的回复")) && (!dshLlm.isAgentLoopRequest || dshLlm.isAgentLoopRequest(finalOpts) === true), finalOpts);

	// 6. HTTP edit validation & round-trip
	const hwEdit = buildSession();
	const editAgent = { session: hwEdit.session, runMaintenance: async (task) => await task(new AbortController().signal) };
	const editCtx = {
		get: (n) => (n === "agents" ? { get: () => editAgent } : n === "sessions" ? { get: () => hwEdit.session, flush: async () => {} } : undefined),
	};
	const badEditRes = mockResponse();
	await handleRecallRequest(editCtx, mockRequest({ sessionId: "session-verify", action: "edit", seq: hwEdit.answer.seq }), badEditRes);
	check("HTTP edit without text answers 400 INVALID_REQUEST", badEditRes.status === 400 && JSON.parse(badEditRes.body).error.code === "INVALID_REQUEST", badEditRes);

	const okEditRes = mockResponse();
	await handleRecallRequest(editCtx, mockRequest({ sessionId: "session-verify", action: "edit", seq: hwEdit.answer.seq, text: "HTTP 编辑回复" }), okEditRes);
	check("HTTP edit answers 200 and updates surface", okEditRes.status === 200 && JSON.parse(okEditRes.body).value.targetKind === "assistant" && prose(hwEdit.session.deriveMessages()).includes("HTTP 编辑回复"), okEditRes.body);
}

console.log("== package.json compatibility against dsh-app-boot ==");
try {
	const { evaluatePluginCompatibility } = await import("@deepseek-ai/dsh-app-boot");
	const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
	check("compatible with 0.1.7-rc.2", evaluatePluginCompatibility(manifest, {}, "0.1.7-rc.2") === undefined);
	check("compatible with 0.2.2-rc.5", evaluatePluginCompatibility(manifest, {}, "0.2.2-rc.5") === undefined);
	check("compatible with 0.3.0-rc.1", evaluatePluginCompatibility(manifest, {}, "0.3.0-rc.1") === undefined);
	check("compatible with 0.3.0-rc.2", evaluatePluginCompatibility(manifest, {}, "0.3.0-rc.2") === undefined);
	check("compatible with 0.3.0", evaluatePluginCompatibility(manifest, {}, "0.3.0") === undefined);
	check("rejects 0.1.6", evaluatePluginCompatibility(manifest, {}, "0.1.6") !== undefined);
	check("rejects 0.4.0-alpha.1", evaluatePluginCompatibility(manifest, {}, "0.4.0-alpha.1") !== undefined);
} catch (error) {
	console.log(`  skip dsh-app-boot compat check (${error.message})`);
}

console.log(failures.length === 0 ? "\nALL CHECKS PASSED" : `\nFAILURES: ${failures.length} -> ${failures.join("; ")}`);
process.exit(failures.length === 0 ? 0 : 1);
