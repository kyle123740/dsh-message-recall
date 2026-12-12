window.__ModuleLoader__.load({ id: "@kyle123740/dsh-message-recall", factory: (require) => {
var module = { exports: {} };
var exports = module.exports;
Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

const React = require("react");
const { useCallback, useEffect, useState } = React;

/**
 * dsh-message-recall — Client half.
 *
 * Gives **every message row** in a conversation a hover action cluster —
 * 撤回 (recall: only messages you sent) / 删除 (delete) / 删除此处及之后 (delete
 * onward) — and hides the rows a tombstone removed, so a deletion reads as a
 * deletion instead of content that quietly came back.
 *
 * No placeholder is rendered where the content was: the deletion leaves no trace
 * in the transcript (only in the model-visible surface and the log). The
 * tombstones are still read, because they are what says which rows are gone.
 *
 * Chat publishes no per-row action slot for user rows, so rows are decorated
 * through the shipped flow markers (`[data-chat-flow]`, `data-chat-flow-key`,
 * `data-chat-flow-kind`). A row is decorated only when its key resolves to a
 * durable message in *this* Session's Chat store, so nothing here can aim at
 * another Session's rows, and a flow that shows a different Session is left
 * untouched.
 */

const PLUGIN_ID = "message-recall";
const ROUTE = "/dsh-message-recall";
const NS = "message-recall";
/**
 * Bundle stamp, printed once on load.
 *
 * The Host reads a plugin's client bundle into memory when the plugin mounts,
 * so editing `lib/client.js` alone does not change what the page downloads: the
 * bundle has to be re-read (disable + enable the plugin) and the page reloaded.
 * The stamp makes "which copy am I actually running" answerable from the console.
 */
const BUILD = "2026-12-12.4";
const SVG_NS = "http://www.w3.org/2000/svg";

//#region styles

const CSS = `
@keyframes dsh-mcr-spin{to{transform:rotate(360deg)}}
@keyframes dsh-mcr-err-in{from{opacity:0;transform:translateY(-2px)}to{opacity:1;transform:translateY(0)}}
.dsh-mcr-tools{position:absolute;top:-15px;right:10px;z-index:8;display:inline-flex;align-items:center;gap:2px;padding:3px 4px;border-radius:999px;background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-2,rgba(32,32,36,.88))));backdrop-filter:blur(12px) saturate(1.2);-webkit-backdrop-filter:blur(12px) saturate(1.2);border:1px solid var(--dsw-elevation-stroke-color,var(--dsw-alias-border-l2,rgba(128,128,128,.22)));box-shadow:var(--dsw-shadow-lv2,0 4px 16px rgba(0,0,0,.18),0 1px 3px rgba(0,0,0,.12));opacity:0;transform:translateY(3px) scale(.98);pointer-events:none;transition:opacity 140ms cubic-bezier(.2,.8,.2,1),transform 140ms cubic-bezier(.2,.8,.2,1)}
.dsh-mcr-tools[data-pinned=true],.dsh-mcr-tools[data-armed-open=true],[data-chat-flow-key]:hover > .dsh-mcr-tools,[data-chat-flow-key]:focus-within > .dsh-mcr-tools{opacity:1;transform:translateY(0) scale(1);pointer-events:auto}
.dsh-mcr-sep{width:1px;height:12px;margin:0 2px;background:var(--dsw-alias-border-l2,rgba(128,128,128,.22));flex-shrink:0}
.dsh-mcr-btn{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:1px solid transparent;border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,#9a9a9a);font:inherit;font-size:12px;font-weight:500;line-height:1;letter-spacing:.01em;cursor:pointer;white-space:nowrap;transition:background-color 120ms ease,color 120ms ease,border-color 120ms ease,transform 90ms ease}
.dsh-mcr-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));color:var(--dsw-alias-label-primary,#eee)}
.dsh-mcr-btn[data-tone=accent]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-accent,var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14)));color:var(--dsw-alias-brand-primary,var(--dsw-alias-label-primary,#eee))}
.dsh-mcr-btn[data-danger=true]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger,rgba(248,113,113,.14));color:var(--dsw-alias-state-error-primary,#f87171)}
.dsh-mcr-btn[data-armed=true],.dsh-mcr-btn[data-armed=true]:hover:not(:disabled){color:var(--dsw-alias-state-error-primary,#f87171);background:var(--dsw-alias-interactive-bg-hover-danger,rgba(248,113,113,.18));border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f87171) 42%,transparent)}
.dsh-mcr-btn:active:not(:disabled){transform:scale(.96)}
.dsh-mcr-btn:disabled{opacity:.55;cursor:default}
.dsh-mcr-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#60a5fa);outline-offset:1px}
.dsh-mcr-ico{width:13px;height:13px;flex-shrink:0;display:inline-block}
.dsh-mcr-btn[data-busy=true] .dsh-mcr-ico{animation:dsh-mcr-spin .75s linear infinite}
.dsh-mcr-error{position:absolute;top:16px;right:10px;z-index:9;max-width:min(420px,80%);color:var(--dsw-alias-state-error-primary,#f87171);background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-2,rgba(38,38,38,.97))));backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#f87171) 35%,transparent);box-shadow:var(--dsw-shadow-lv2,0 4px 16px rgba(0,0,0,.2));border-radius:10px;padding:6px 11px;font-size:12px;line-height:1.5;animation:dsh-mcr-err-in 140ms ease}
@media (prefers-reduced-motion:reduce){.dsh-mcr-tools,.dsh-mcr-btn,.dsh-mcr-error{transition:none;animation:none}.dsh-mcr-btn[data-busy=true] .dsh-mcr-ico{animation:none}}
`;

function ensureStyle() {
	if (typeof document === "undefined" || document.querySelector(`style[data-plugin-css="${NS}"]`)) return;
	const tag = document.createElement("style");
	tag.dataset.plugin = NS;
	tag.dataset.pluginCss = NS;
	tag.textContent = CSS;
	document.head.appendChild(tag);
}

/** Drop every element this plugin injected into shipped rows. */
function removeInjectedDom() {
	if (typeof document === "undefined") return;
	for (const node of document.querySelectorAll(".dsh-mcr-note, .dsh-mcr-error, .dsh-mcr-tools")) node.remove();
}

/** Remove the plugin-scoped stylesheet on full plugin unload. */
function removeStyle() {
	if (typeof document === "undefined") return;
	document.querySelector(`style[data-plugin-css="${NS}"]`)?.remove();
}

//#endregion

//#region dictionaries

const zh = {
	"action.recall": "撤回",
	"title.recall": "撤回这条消息并回填到输入框",
	"title.recallWithReply": "撤回这条提问及其 AI 回复，并回填原文到输入框",
	"action.reroll": "重roll",
	"title.reroll": "删除此回复并重新生成",
	"title.rerollTruncate": "从此回复起截断后续对话并重新生成",
	"action.delete": "删除",
	"title.delete": "删除这条消息",
	"action.deleteFrom": "删此后",
	"title.deleteFrom": "删除此消息及之后的全部内容",
	"action.armDelete": "确认删除",
	"action.armDeleteFrom": "确认截断",
	"action.armReroll": "确认重roll",
	"placeholder.image": "[图片]",
	"placeholder.file": "[文件 {name}]",
	"error.FORBIDDEN": "请求来源被拒绝。",
	"error.AGENT_BUSY": "任务正在运行，请等它结束（或先点停止）再撤回/删除/重roll。",
	"error.TARGET_NOT_FOUND": "这条消息已经变化，或早已被撤回/删除。",
	"error.SESSION_NOT_LIVE": "这条会话当前没有运行中的 Agent，先打开它再操作。",
	"error.NOT_A_USER_MESSAGE": "只有你自己发出的消息可以撤回；AI 回复请用「删除」或「重roll」。",
	"error.NOT_AN_ASSISTANT_MESSAGE": "只有 AI 回复或工具行可以重roll。",
	"error.NO_USER_PROMPT": "找不到对应的用户提问，无法重roll。",
	"error.NOT_DELETABLE": "系统提示不能撤回、删除或重roll。",
	"error.SPAN_NOT_CONTIGUOUS": "这一步与其它内容交错（可能已被压缩），无法单独操作。",
	"error.generic": "操作失败：{message}",
};
const en = {
	"action.recall": "Recall",
	"title.recall": "Recall message back to composer",
	"title.recallWithReply": "Recall this prompt and its AI reply back to composer",
	"action.reroll": "Reroll",
	"title.reroll": "Regenerate this reply",
	"title.rerollTruncate": "Truncate later turns and regenerate this reply",
	"action.delete": "Delete",
	"title.delete": "Delete this message",
	"action.deleteFrom": "Trim",
	"title.deleteFrom": "Delete this message and everything after it",
	"action.armDelete": "Confirm?",
	"action.armDeleteFrom": "Trim all?",
	"action.armReroll": "Reroll?",
	"placeholder.image": "[Image]",
	"placeholder.file": "[File {name}]",
	"error.FORBIDDEN": "Request origin rejected.",
	"error.AGENT_BUSY": "Wait for the task to finish before recalling, deleting, or rerolling.",
	"error.TARGET_NOT_FOUND": "This message changed, or was already recalled or deleted.",
	"error.SESSION_NOT_LIVE": "This Session has no live Agent; open it first.",
	"error.NOT_A_USER_MESSAGE": "Only messages you sent can be recalled; use Delete or Reroll for replies.",
	"error.NOT_AN_ASSISTANT_MESSAGE": "Only AI replies or tool rows can be rerolled.",
	"error.NO_USER_PROMPT": "No preceding user prompt was found for reroll.",
	"error.NOT_DELETABLE": "The system prompt cannot be recalled, deleted, or rerolled.",
	"error.SPAN_NOT_CONTIGUOUS": "This step is interleaved (likely compacted) and cannot be removed alone.",
	"error.generic": "Operation failed: {message}",
};

/** Fill `{slot}` placeholders in a dictionary template. */
function fill(text, slots) {
	if (!slots) return text;
	let out = text;
	for (const [name, value] of Object.entries(slots)) out = out.split(`{${name}}`).join(String(value));
	return out;
}

/** The active dictionary: Chinese locales win, anything else reads English. */
function tableFor(active) {
	return typeof active === "string" && active.toLowerCase().startsWith("zh") ? zh : en;
}

//#endregion

//#region wire

async function recallRpc(body) {
	const response = await fetch(ROUTE, {
		method: "POST",
		credentials: "same-origin",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	let envelope = null;
	try {
		envelope = await response.json();
	} catch {
		envelope = null;
	}
	if (envelope && envelope.ok === true) return envelope.value;
	const error = new Error(envelope?.error?.message ?? `HTTP ${String(response.status)}`);
	error.code = envelope?.error?.code;
	throw error;
}

//#endregion

//#region model readers

/**
 * The durable event window of one materialized Client Session.
 * `sessions.binding(id)` is the 0.1.7 face; `sessions.get(id)` is the older one,
 * kept so a missing session face degrades instead of throwing.
 */
function eventSourceOf(sessions, sessionId) {
	if (sessions === undefined || sessionId === undefined) return undefined;
	const binding = sessions.binding?.(sessionId) ?? sessions.get?.(sessionId);
	return binding?.eventSource;
}

/** Plain text of a message row, with non-text blocks named. */
function rowText(content, table) {
	const blocks = Array.isArray(content) ? content : [];
	const parts = [];
	const imageLabel = table?.["placeholder.image"] ?? "[图片]";
	const fileTemplate = table?.["placeholder.file"] ?? "[文件 {name}]";
	for (const block of blocks) {
		if (block?.type === "text" && typeof block.text === "string") parts.push(block.text);
		else if (block?.type === "image") parts.push(imageLabel);
		else if (block?.type === "file") parts.push(fill(fileTemplate, { name: block.file?.name ?? "" }).trim());
	}
	return parts.join("\n");
}

/** The row kinds that stand for one durable surface message. */
const ACTIONABLE = new Set(["user", "steering", "assistant-step", "tool-call"]);

/** The durable surface seq of one Chat node, or undefined for a synthetic row. */
function seqOf(node) {
	if (node === undefined) return undefined;
	const data = node.data ?? {};
	if (Number.isSafeInteger(data.seq)) return data.seq;
	if (data.finalNode !== undefined && Number.isSafeInteger(data.finalNode.seq)) return data.finalNode.seq;
	return Number.isSafeInteger(node.anchorSeq) && node.anchorSeq >= 0 ? node.anchorSeq : undefined;
}

/**
 * Which durable seqs a set of tombstones hides.
 *
 * The transcript is built from **append-origin** events on purpose: a surface
 * replacement takes content out of the *model* history but deliberately leaves
 * the human transcript alone (the surface is the wrong source for it — a landed
 * replacement would silently erase rows the user already read). So the rows a
 * recall/delete removed have to be hidden here, derived from the durable
 * tombstones the Host wrote; otherwise the operation looks like it did nothing,
 * and does nothing again after every reload.
 *
 * @returns a predicate over one row's durable seq.
 */
function shadowRanges(notes) {
	const exact = new Set();
	const spans = [];
	for (const note of notes) {
		for (const seq of note.removed) exact.add(seq);
		// A migration tombstone only replaces an older empty tombstone on the
		// surface while preserving `source.removed`; its own `seq` sits after
		// later turns, so never treat it as an open-ended `deleteFrom` span.
		if (note.action === "migrate" || note.migratedFrom !== undefined) continue;
		if (note.action === "reroll") {
			// A reroll replacement re-anchors the original user prompt (`startSeq`)
			// on the model surface, so the UI must keep that prompt row visible
			// and hide only the old reply + truncated tail (`[hideStartSeq, note.seq)`).
			const hideFrom = Number.isSafeInteger(note.hideStartSeq)
				? note.hideStartSeq
				: (Number.isSafeInteger(note.removed[0])
					? note.removed[0]
					: (Number.isSafeInteger(note.startSeq) ? note.startSeq + 1 : undefined));
			if (Number.isSafeInteger(hideFrom) && hideFrom < note.seq) {
				spans.push({ from: hideFrom, to: note.seq, open: true });
			}
			continue;
		}
		// The event's own `surfaceOp` endpoints are the authority on what was
		// shadowed; `source.removed` is a plugin-side supplement only.
		const from = Number.isSafeInteger(note.startSeq) ? note.startSeq : note.removed[0];
		const last = Number.isSafeInteger(note.endSeq) ? note.endSeq : note.removed[note.removed.length - 1];
		if (!Number.isSafeInteger(from)) continue;
		// A truncate hides everything from the target up to the tombstone, log-only
		// rows in that range included; a single removal hides only its own span.
		const open = note.action === "deleteFrom";
		spans.push({ from, to: open ? note.seq : last, open });
	}
	return (seq) => seq !== undefined && (exact.has(seq) || spans.some((span) => (span.open ? seq >= span.from && seq < span.to : seq >= span.from && seq <= span.to)));
}

/** This plugin's tombstones, read back from the Session's own event window. */
function tombstonesOf(window) {
	const notes = [];
	for (const entry of window?.entries ?? []) {
		if (entry?.type !== "event" || entry.event?.type !== "user/message") continue;
		const event = entry.event;
		const op = event.surfaceOp;
		if (op === null || typeof op !== "object" || op.op !== "replace") continue;
		const source = event.data?.source;
		// `producer` is the tombstone's identity in the durable shape; `plugin`
		// matches a tombstone written by an earlier build during the same page
		// session, before the format-legal source field existed.
		const owned = source?.producer === PLUGIN_ID || (source?.kind === "plugin" && source?.plugin === PLUGIN_ID);
		if (owned !== true) continue;
		notes.push({
			seq: event.seq,
			startSeq: Number.isSafeInteger(op.startSeq) ? op.startSeq : undefined,
			endSeq: Number.isSafeInteger(op.endSeq) ? op.endSeq : undefined,
			action: typeof source.action === "string" ? source.action : "delete",
			migratedFrom: Number.isSafeInteger(source.migratedFrom) ? source.migratedFrom : undefined,
			rerollPromptSeq: Number.isSafeInteger(source.rerollPromptSeq) ? source.rerollPromptSeq : undefined,
			hideStartSeq: Number.isSafeInteger(source.hideStartSeq) ? source.hideStartSeq : undefined,
			turn: Number.isSafeInteger(source.turn) ? source.turn : null,
			turns: Array.isArray(source.turns) ? source.turns.filter((t) => Number.isSafeInteger(t)) : [],
			removed: Array.isArray(source.removed) ? source.removed.filter((seq) => Number.isSafeInteger(seq)) : [],
			kinds: Array.isArray(source.kinds) ? source.kinds : [],
			preview: typeof source.preview === "string" ? source.preview : "",
			truncated: source.truncated === true,
		});
	}
	return notes;
}

//#endregion

//#region DOM building

const ICON_PATHS = {
	recall: ["M6 5 2 9l4 4", "M2 9h8a4 4 0 0 1 0 8H8.5"],
	reroll: ["M13.5 8a5.5 5.5 0 1 1-1.6-3.9L13.5 5.7", "M13.5 2.5v3.2h-3.2"],
	delete: ["M2.5 4.5h11", "M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5", "M4 4.5l.7 8.3a1.2 1.2 0 0 0 1.2 1.1h4.2a1.2 1.2 0 0 0 1.2-1.1l.7-8.3"],
	deleteFrom: ["M4.2 3.2a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2Z", "M4.2 9.6a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2Z", "M5.6 5.6 13.5 12", "M5.6 10.4 13.5 4"],
};

function createIcon(kind) {
	if (typeof document === "undefined" || typeof document.createElementNS !== "function") return null;
	const paths = ICON_PATHS[kind];
	if (!paths) return null;
	const svg = document.createElementNS(SVG_NS, "svg");
	svg.setAttribute("class", "dsh-mcr-ico");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("fill", "none");
	svg.setAttribute("stroke", "currentColor");
	svg.setAttribute("stroke-width", "1.65");
	svg.setAttribute("stroke-linecap", "round");
	svg.setAttribute("stroke-linejoin", "round");
	svg.setAttribute("aria-hidden", "true");
	for (const d of paths) {
		const path = document.createElementNS(SVG_NS, "path");
		path.setAttribute("d", d);
		svg.appendChild(path);
	}
	return svg;
}

function separator() {
	const sep = document.createElement("span");
	sep.className = "dsh-mcr-sep";
	sep.setAttribute?.("aria-hidden", "true");
	return sep;
}

function button(holder, label, options, onFire) {
	const node = document.createElement("button");
	node.type = "button";
	node.className = "dsh-mcr-btn";
	const title = options?.title ?? label;
	node.title = title;
	node.setAttribute?.("aria-label", title);
	if (options?.action) node.dataset.action = options.action;
	if (options?.tone) node.dataset.tone = options.tone;
	if (options?.danger === true) node.dataset.danger = "true";

	const icon = createIcon(options?.icon ?? options?.action);
	if (icon !== null) node.appendChild(icon);
	const labelEl = document.createElement("span");
	labelEl.className = "dsh-mcr-label";
	labelEl.textContent = label;
	node.appendChild(labelEl);

	if (options?.armWith === undefined) {
		node.addEventListener("click", () => {
			if (!node.disabled) onFire(node);
		});
		return node;
	}
	// Destructive actions arm on the first click and fire on the second.
	let armed = false;
	let timer = 0;
	const disarm = () => {
		armed = false;
		delete node.dataset.armed;
		labelEl.textContent = label;
		const stillArmed = [...holder.querySelectorAll(".dsh-mcr-btn")].some((btn) => btn.dataset.armed === "true");
		if (!stillArmed) delete holder.dataset.armedOpen;
	};
	node.addEventListener("click", () => {
		if (node.disabled) return;
		if (!armed) {
			armed = true;
			node.dataset.armed = "true";
			holder.dataset.armedOpen = "true";
			labelEl.textContent = options.armWith;
			timer = window.setTimeout(disarm, 4000);
			return;
		}
		window.clearTimeout(timer);
		disarm();
		onFire(node);
	});
	return node;
}

function flashError(row, table, error) {
	row.querySelector(":scope > .dsh-mcr-error")?.remove();
	const box = document.createElement("div");
	box.className = "dsh-mcr-error";
	const key = `error.${String(error?.code ?? "")}`;
	box.textContent = table[key] ?? fill(table["error.generic"], { message: error?.message ?? String(error) });
	row.appendChild(box);
	window.setTimeout(() => box.remove(), 7000);
}

/** Whether an element carries `[data-chat-flow]` in either browser DOM or tiny test DOM. */
function hasChatFlowAttr(node) {
	if (!node || node.nodeType === 3) return false;
	return node.dataset?.chatFlow !== undefined || node.attributes?.has?.("data-chat-flow") || node.hasAttribute?.("data-chat-flow") === true;
}

/** True when a `[data-chat-flow]` container sits inside an outer `[data-chat-flow]` (e.g. ChatGroupSeat). */
function isNestedInFlow(flow) {
	let cursor = flow?.parentElement ?? null;
	while (cursor) {
		if (hasChatFlowAttr(cursor)) return true;
		cursor = cursor.parentElement ?? null;
	}
	return false;
}

/** True when a DOM node belongs to a `[data-chat-flow]` subtree or contains one. */
function touchesChatFlow(node) {
	if (!node) return false;
	let cursor = node;
	while (cursor) {
		if (hasChatFlowAttr(cursor)) return true;
		cursor = cursor.parentElement ?? null;
	}
	return typeof node.querySelector === "function" && node.querySelector("[data-chat-flow]") !== null;
}

/** Add or refresh one row's hover action cluster. */
function decorateRow(row, target, table, onAct) {
	row.style.position = "relative";
	const tools = row.querySelector(":scope > .dsh-mcr-tools");
	// The label language and whether reroll sits at the latest turn are part of
	// the signature, so adding a later turn automatically upgrades reroll to armed confirm.
	const mode = target.recallable ? (target.hasReply ? "r1" : "r0") : (target.rerollDirect ? "a1" : "a0");
	const signature = `${String(target.seq)}:${mode}:${table === zh ? "zh" : "en"}`;
	if (tools !== null && tools.dataset.sig === signature) return;
	tools?.remove();

	const holder = document.createElement("div");
	holder.className = "dsh-mcr-tools";
	holder.dataset.sig = signature;
	if (target.recallable) {
		holder.appendChild(button(holder, table["action.recall"], {
			action: "recall",
			icon: "recall",
			tone: "accent",
			title: target.hasReply ? table["title.recallWithReply"] : table["title.recall"],
		}, (btn) => onAct("recall", holder, btn)));
	} else {
		holder.appendChild(button(holder, table["action.reroll"], {
			action: "reroll",
			icon: "reroll",
			tone: "accent",
			title: target.rerollDirect ? table["title.reroll"] : table["title.rerollTruncate"],
			...(target.rerollDirect ? {} : { danger: true, armWith: table["action.armReroll"] }),
		}, (btn) => onAct("reroll", holder, btn)));
	}
	holder.appendChild(separator());
	holder.appendChild(button(holder, table["action.delete"], {
		action: "delete",
		icon: "delete",
		danger: true,
		title: table["title.delete"],
		armWith: table["action.armDelete"],
	}, (btn) => onAct("delete", holder, btn)));
	holder.appendChild(button(holder, table["action.deleteFrom"], {
		action: "deleteFrom",
		icon: "deleteFrom",
		danger: true,
		title: table["title.deleteFrom"],
		armWith: table["action.armDeleteFrom"],
	}, (btn) => onAct("deleteFrom", holder, btn)));
	row.appendChild(holder);
}

//#endregion

//#region controller

/**
 * Headless session-scoped entry that owns row decoration and the tombstone
 * hiding. It renders nothing: its work is the DOM it hangs on shipped rows.
 */
function RecallController({ sessionId, kit, inputActions, useChat, useSession }) {
	globalThis.__MCR_MOUNTED__ = BUILD;
	const order = useChat((snapshot) => snapshot.order);
	const nodes = useChat((snapshot) => snapshot.nodes);
	const running = useSession((snapshot) => snapshot.running);
	const [revision, bump] = useState(0);

	const sessions = kit?.sessions;
	const locale = kit?.locale;

	// Re-read the durable window when it publishes, and re-translate on a
	// locale switch (the DOM copy is built outside React's `t`).
	useEffect(() => {
		const source = eventSourceOf(sessions, sessionId);
		if (source === undefined) return undefined;
		return source.subscribe(() => bump((value) => value + 1));
	}, [sessions, sessionId]);
	useEffect(() => {
		if (locale?.subscribe === undefined) return undefined;
		return locale.subscribe(() => bump((value) => value + 1));
	}, [locale]);

	const table = tableFor(locale?.getLocale?.().active);

	const sync = useCallback(() => {
		if (typeof document === "undefined") {
			// Never leave the hook undefined on a bail-out: "no snapshot" must mean
			// "this bundle is not running", not "it ran and gave up early".
			globalThis.__MCR_DEBUG__ = { build: BUILD, sessionId, blocked: "no document" };
			return;
		}
		// The durable window is what the hiding needs. Row decoration does not, so a
		// missing session face must never cost the action clusters.
		const source = eventSourceOf(sessions, sessionId);
		const tombstones = source === undefined ? [] : tombstonesOf(source.getSnapshot());
		if (source === undefined && globalThis.__MCR_NO_WINDOW_WARNED__ !== true) {
			// Never fail silently again: a missing session face costs the hiding, not
			// the buttons, so the only visible symptom is "the delete did nothing".
			globalThis.__MCR_NO_WINDOW_WARNED__ = true;
			console.warn("[message-recall] no session event window: rows removed by a tombstone cannot be hidden (decorating rows only). Check the injected `sessions` service.");
		}
		const shadowed = shadowRanges(tombstones);
		const byKey = new Map();
		// Every row's position in the flow, actionable or not: the log-only rows
		// (retry notice, turn error, action bar) are not deletable themselves, but a
		// truncate must still take them out of view with the content around them.
		const anchorByKey = new Map();
		const visibleUserSeqs = [];
		const visibleActionable = [];
		for (const key of order) {
			const node = nodes.get(key);
			if (node === undefined) continue;
			if (Number.isSafeInteger(node.anchorSeq)) anchorByKey.set(key, node.anchorSeq);
			if (!ACTIONABLE.has(node.kind)) continue;
			const seq = seqOf(node);
			if (seq === undefined) continue;
			const recallable = node.kind === "user" || node.kind === "steering";
			const visible = !shadowed(node.anchorSeq);
			if (recallable && visible) visibleUserSeqs.push(seq);
			const entry = {
				seq,
				recallable,
				hasReply: false,
				rerollDirect: false,
				text: rowText(node.data?.content ?? node.data?.finalNode?.content, table),
			};
			byKey.set(key, entry);
			if (visible) visibleActionable.push(entry);
		}
		for (let i = 0; i < visibleActionable.length; i += 1) {
			const entry = visibleActionable[i];
			if (!entry.recallable) {
				entry.rerollDirect = !visibleUserSeqs.some((userSeq) => userSeq > entry.seq);
				continue;
			}
			for (let j = i + 1; j < visibleActionable.length; j += 1) {
				const nextEntry = visibleActionable[j];
				if (nextEntry.recallable) break;
				entry.hasReply = true;
				break;
			}
		}
		// Support hook: what this code actually saw on its last pass. When a
		// report says "hiding did not work", one `JSON.stringify(__MCR_DEBUG__)`
		// answers whether the tombstone arrived, what range it carries, and which
		// seq each row resolved to — without anyone guessing from a screenshot.
		const debug = { build: BUILD, at: Date.now(), sessionId, orderLength: order.length, eventSource: source !== undefined, decoratable: byKey.size, tombstones: tombstones.map((note) => ({ seq: note.seq, action: note.action, startSeq: note.startSeq, endSeq: note.endSeq, removed: note.removed })), rows: [], hidden: 0 };
		globalThis.__MCR_DEBUG__ = debug;

		for (const flow of document.querySelectorAll("[data-chat-flow]")) {
			// Skip nested `[data-chat-flow]` containers (such as ChatGroupSeat's
			// collapsible body in 0.2.2+) so rows are processed once by the outer flow.
			if (isNestedInFlow(flow)) continue;
			const allKeyed = [...flow.querySelectorAll("[data-chat-flow-key]")];
			const rows = allKeyed.filter((row) => row.dataset.chatGroupKey === undefined);
			const groups = allKeyed.filter((row) => row.dataset.chatGroupKey !== undefined);
			// A flow that shows no row of this Session belongs to another
			// Session (e.g. a Sidebar chat tab): leave it alone entirely.
			if (rows.length > 0 && !rows.some((row) => byKey.has(row.dataset.chatFlowKey))) continue;

			for (const row of rows) {
				const key = row.dataset.chatFlowKey;
				const anchor = anchorByKey.get(key);
				if (debug.rows.length < 300) debug.rows.push({ key, kind: row.dataset.chatFlowKind, turn: row.dataset.chatTurn, anchor, shadowed: shadowed(anchor) });
				if (shadowed(anchor)) {
					// Removed by a tombstone: out of the model history already, so out
					// of the transcript too. Only rows this code hid get un-hidden.
					debug.hidden += 1;
					row.hidden = true;
					row.dataset.mcrHidden = "1";
					row.querySelector(":scope > .dsh-mcr-tools")?.remove();
					continue;
				}
				if (row.dataset.mcrHidden === "1") {
					row.hidden = false;
					delete row.dataset.mcrHidden;
				}
				const target = byKey.get(key);
				if (target === undefined || running) {
					row.querySelector(":scope > .dsh-mcr-tools")?.remove();
					continue;
				}
				decorateRow(row, target, table, async (action, holder, btn) => {
					holder.dataset.pinned = "true";
					if (btn) btn.dataset.busy = "true";
					const buttons = [...holder.querySelectorAll(".dsh-mcr-btn")];
					for (const item of buttons) item.disabled = true;
					try {
						await recallRpc({ sessionId, action, seq: target.seq });
						if (action === "recall" && target.text !== "") {
							inputActions?.setDraft(target.text);
							inputActions?.focus();
						}
					} catch (error) {
						flashError(row, table, error);
					} finally {
						for (const item of buttons) item.disabled = false;
						if (btn) delete btn.dataset.busy;
						delete holder.dataset.pinned;
					}
				});
			}

			// A Turn whose every message row went away keeps only its action bar
			// and/or collapsible process toggle (projected from boundary events).
			// Reading alone with nothing above it looks broken, so hide them with
			// the content they belonged to — and bring them back if rows return.
			const tombstoneTurns = new Set();
			for (const note of tombstones) {
				if (Number.isSafeInteger(note.turn)) tombstoneTurns.add(String(note.turn));
				for (const t of note.turns) tombstoneTurns.add(String(t));
			}
			const hiddenInTurn = new Set();
			const perTurn = new Map();
			for (const row of rows) {
				const turn = row.dataset.chatTurn;
				if (turn === undefined) continue;
				if (row.dataset.mcrHidden === "1") hiddenInTurn.add(turn);
				const group = perTurn.get(turn) ?? { tails: [], processes: [], others: 0 };
				// Tails and process toggles are collected whatever their visibility:
				// one hidden last round must be able to come back. Content rows only
				// count when visible, so a shadowed prompt does not keep them alive.
				if (row.dataset.chatFlowKind === "turn-tail") group.tails.push(row);
				else if (row.dataset.chatFlowKind === "turn-process") group.processes.push(row);
				else if (!row.hidden) group.others += 1;
				perTurn.set(turn, group);
			}
			for (const [turn, group] of perTurn) {
				const orphaned = group.others === 0 && (tombstoneTurns.has(turn) || hiddenInTurn.has(turn));
				for (const tail of group.tails) {
					if (tail.dataset.mcrHidden === "1") continue;
					tail.hidden = orphaned;
				}
				for (const processRow of group.processes) {
					if (processRow.dataset.mcrHidden === "1") continue;
					processRow.hidden = orphaned;
				}
			}

			// Hide a ChatGroupSeat wrapper when every member row inside it is hidden.
			for (const groupEl of groups) {
				const members = [...groupEl.querySelectorAll("[data-chat-flow-key]")].filter((el) => el.dataset.chatGroupKey === undefined);
				if (members.length === 0) continue;
				const allHidden = members.every((member) => member.hidden === true);
				if (allHidden) {
					groupEl.hidden = true;
					groupEl.dataset.mcrGroupHidden = "1";
				} else if (groupEl.dataset.mcrGroupHidden === "1") {
					groupEl.hidden = false;
					delete groupEl.dataset.mcrGroupHidden;
				}
			}
		}
	}, [order, nodes, running, sessionId, sessions, table, inputActions, revision]);

	useEffect(() => {
		ensureStyle();
	}, []);

	// The clusters are plain DOM this plugin appends to shipped rows, so React
	// unmounting the controller does NOT take them with it (a session switch
	// replaces the controller). Plugin-level teardown handles a full unload; this
	// covers the component's own life.
	useEffect(() => () => {
		removeInjectedDom();
	}, []);

	// Decorate after React has committed the rows.
	useEffect(() => {
		const frame = requestAnimationFrame(sync);
		return () => cancelAnimationFrame(frame);
	}, [sync]);

	// Rows enter and leave through renders we do not own; watch the DOM, but
	// ignore the mutations this plugin makes itself.
	useEffect(() => {
		if (typeof MutationObserver === "undefined") return undefined;
		let queued = 0;
		const own = (node) => node.nodeType === 1 && (node.classList?.contains("dsh-mcr-tools") || node.classList?.contains("dsh-mcr-note") || node.classList?.contains("dsh-mcr-error"));
		const observer = new MutationObserver((records) => {
			const foreign = records.some((record) => {
				const targetInFlow = touchesChatFlow(record.target);
				return [...record.addedNodes, ...record.removedNodes].some((node) => !own(node) && (targetInFlow || touchesChatFlow(node)));
			});
			if (!foreign || queued !== 0) return;
			queued = requestAnimationFrame(() => {
				queued = 0;
				sync();
			});
		});
		observer.observe(document.body, { childList: true, subtree: true });
		return () => {
			observer.disconnect();
			if (queued !== 0) cancelAnimationFrame(queued);
		};
	}, [sync]);

	return null;
}

//#endregion

//#region plugin

/**
 * `sessions` MUST be declared here.
 *
 * v0.1.4 dropped it and read `ctx.get?.("sessions") ?? ctx.sessions` instead, to
 * make sure a late service could not leave the plugin inactive. That fixed the
 * buttons and silently broke the hiding: an undeclared service is not reachable
 * through the context, so the session event window came back undefined, row
 * decoration kept working (it only needs the Chat store) and no tombstone was
 * ever read — deletions stopped being hidden with nothing in the console.
 * Declaring it is what makes `ctx.sessions` real; the fallback stays for safety.
 */
const inject = ["slots", "locale", "sessions"];

function apply(ctx) {
	console.info(`[message-recall] client bundle ${BUILD}`);
	// Guard against the SAME page loading two copies of this bundle (a profile can
	// mount the plugin through more than one Host row, and each row contributes its
	// own boot-graph entry): a second `register` with the same entry id is a
	// SlotCore throw, and two controllers would fight over the same rows. The flag
	// rides a global so it holds across module instances — and it is RELEASED when
	// this registration is disposed, because the client runner legitimately
	// unloads and re-applies a plugin (toggling it in Settings does exactly that).
	// A forever-true flag would leave the plugin dead after the first unload.
	if (globalThis.__DSH_MESSAGE_RECALL_APPLIED__ === true) return;
	globalThis.__DSH_MESSAGE_RECALL_APPLIED__ = true;
	ctx.effect(() => () => {
		globalThis.__DSH_MESSAGE_RECALL_APPLIED__ = false;
	}, "message-recall: release the apply guard");
	ensureStyle();
	ctx.effect(() => ctx.locale.register(NS, { zh, en }), "message-recall: dictionaries");
	// The clusters are raw DOM appended to shipped rows, so unloading the plugin
	// does not take them with it: without this, toggling the plugin in Settings
	// leaves stale clusters (and any note an older build appended) behind.
	ctx.effect(() => () => {
		removeInjectedDom();
		removeStyle();
	}, "message-recall: drop injected DOM");

	const kit = {
		sessions: ctx.sessions ?? ctx.get?.("sessions"),
		locale: ctx.locale,
	};


	ctx.slots.inject("conversation.input.overlay", () => ctx.slots.register({
		name: "conversation.input.overlay",
		id: NS,
		order: 50,
		locale: NS,
		inject: () => ({ recallKit: kit }),
	}, (props) => React.createElement(RecallController, { ...props, kit: props.recallKit })), "message-recall: per-message recall and delete");
}

exports.apply = apply;
exports.inject = inject;
exports.BUILD = BUILD;
exports.eventSourceOf = eventSourceOf;
exports.recallRpc = recallRpc;
exports.seqOf = seqOf;
exports.shadowRanges = shadowRanges;
exports.tombstonesOf = tombstonesOf;
exports.tableFor = tableFor;
return module.exports;
} });
