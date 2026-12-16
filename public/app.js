// Browser client: chat list, transcript, settings, and chat actions (send, steer, fork).
import { isReviewContinuation } from "./views/review-view.js";
import { isKeepGoingContinuation } from "./views/keep-going-view.js";
import { isTurnLimitContinuation } from "./views/turn-limit-view.js";
import { answerMessage, questionHint, optionForKey } from "./views/ask-view.js";
import { cleanForSpeech, autoReadStep, encodeWav, splitSpeechChunks, vadStep, VAD_POLL_MS } from "./views/voice-view.js";
import { applyEmotionTag, speechCacheKey } from "./views/voice-view.js";
import { pushDecisionMessage, pushSummaryLine, commitLine, fileLine, PUSH_CHOICES } from "./views/push-view.js";
import { renderMarkdown, enhanceCode } from "./views/markdown-view.js";
import { toolSummary, extractEvidenceId } from "./views/tool-view.js";
import { pairSteps, summarizeRun, formatRunSummary, diffCounts, tailLines, targetOf } from "./views/run-view.js";
import { pillFor } from "./views/event-view.js";
import { createBlockCache, blockSignature } from "./block-cache.js";
import { delegateCallInfo, delegateResultInfo, delegateCallLabel, delegateResultLabel, runningSubagentText, openSubagentMessage, cancelSubagentMessage, subagentCountsText, SUBAGENT_ICON } from "./views/delegate-view.js";
import { groupByFolder, visibleChatPairs, CHAT_PREVIEW_COUNT } from "./chat-order.js";
import { orderFolderGroups } from "./folder-pins.js";
import { sidebarSections, filterSidebarGroups, firstMatchId, folderOptions, settingsFolderOptions, NEW_FOLDER_OPTION, parseRail, RAIL_KEY, RAIL_WIDTH, chatInitials } from "./views/sidebar-view.js";
import { wsUrl } from "./ws-url.js";
import { followAfterScroll } from "./scroll-follow.js";
import { workingText, workingDetailText, workingLabelFor, workingByIdFromChats, folderWorkingChats, folderAttentionChats, folderActivityState, unreadIdsFromWorkingFlip, attentionLabelFor, formatRelativeTime, formatAbsoluteDate, failedLabelFor, failedByIdFromChats } from "./views/working-view.js";
import { tabActivityState, tabTitle, iconHref } from "./views/tab-view.js";
import { statusState } from "./views/status-view.js";
import { forgetDismissedFor, messageDuration, noticeAction, noticeKey } from "./views/message-view.js";
import { createWsRequester } from "./ws-request.js";
import { createToastView, normalizeMessage } from "./views/toast-view.js";
import { createConfirmAction } from "./views/confirm-view.js";
import { ICONS } from "./views/icons-view.js";
import { chatStatsText } from "./views/chat-stats-view.js";
import { queuedCards, queuedDeleteMessage, queuedSteerNowMessage, queuedDeliverNowMessage, restoredComposerValue } from "./views/steer-view.js";
import { waitingCount, dockHeaderText } from "./views/dock-view.js";
import { contextRing, modelChipText, usageRows, formatElapsed, folderLabelText } from "./views/header-view.js";
import { notificationsFor, liveKeys, attentionLiveKeys, notifyPromptNeeded, notifyDeniedPendingSignature, backgroundPendingSignature, notifySuppressedByDedupeSignature, durationForKind } from "./views/notify-view.js";
import { CHAT_WIDTH_KEY, CHAT_WIDTH_STEP, clampChatWidth, parseChatWidth } from "./chat-width.js";
import { LAST_CHAT_KEY, parseLastChatId, lastChatDecision } from "./last-chat.js";
import { FOCUS_KEY, parseFocusMode, backgroundWaitingCount, escapeExitsFocus } from "./views/focus-view.js";
import { agentsCountText } from "./agents-count.js";
import { attachCodeSelection } from "./code-selection.js";
// The socket reconnects by itself after a drop (proxy timeout, network blip). Each ws.send call reads the
// current `ws`, so a new socket takes over without changes at the call sites.
let ws;
// Arch F PR3-2: every request goes through sendMsg, which stamps a correlation id the
// server echoes on direct replies. Ids are additive, so a server that ignores them
// (older build) changes nothing. (Review fix: the write-only pending-request registry
// that used to mirror these ids had no reader and leaked one entry per no-reply
// request — submit/abort successes send no direct reply — so it was removed; the
// wsRequester below owns real pending tracking for the panels it serves.)
let requestSeq = 0;
function makeRequestId() {
	return typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID() : "req-" + ++requestSeq;
}
function sendMsg(obj) {
	const requestId = makeRequestId();
	ws.send(JSON.stringify({ ...obj, requestId }));
}
// Arch F PR3-5: promise-based requests for the opted-in panels (settings/secrets/
// portal/mcp/folders/schedules/voice-keys). The requester owns its pending map and
// settles from the same stamped replies; the global handler still routes every
// reply and surfaces errors, so panel call sites only await completion here.
const wsRequester = createWsRequester((data) => ws.send(data), makeRequestId);
let retryMs = 1000;
// This page was loaded from one build; the server may now run another (a deploy). Show a bar so the user reloads.
const pageBuild = document.querySelector('meta[name="pdw-build"]')?.content ?? "";
function checkBuild(serverBuild) {
	if (!pageBuild || pageBuild === "__BUILD__" || pageBuild === serverBuild) return;
	document.getElementById("updatebar").hidden = false;
}
document.getElementById("updatereload").onclick = () => location.reload();

function connect() {
	ws = new WebSocket(wsUrl(location));
	ws.onopen = () => {
		retryMs = 1000;
		setStatus("ok");
		sendMsg({ type: "build.status" });
		sendMsg({ type: "auth.status" });
		sendMsg({ type: "mcp.list" });
		sendMsg({ type: "secrets.list" });
		sendMsg({ type: "portal.status" });
		sendMsg({ type: "voice.status" });
		// Return to the chat that was open before the drop.
		if (openId !== null) sendMsg({ type: "chat.open", conversationId: openId });
	};
	ws.onclose = () => {
		// The TTS watchdog state below is declared later in the file; this only runs on a socket
		// event, after the whole script has been evaluated, so those bindings are initialised by then.
		ttsGen++;
		wsRequester.rejectAll(new Error("Connection closed.")); // PR3-5: pending promises reject: no reply can arrive on a dead socket; reconnect stamps fresh ids
		if (ttsTimer) clearTimeout(ttsTimer);
		ttsTimer = null;
		const wasTtsPending = ttsPending;
		if (ttsPending) {
			ttsPending = false;
			setVoiceMsg("Connection lost while reading. Click Read aloud to try again.");
		}
		// Both waits can be outstanding: the "" variant must not overwrite the lost-while-reading
		// message above (wasTtsPending), though the sttPending reset still happens either way.
		if (!ttsPending && sttPending) {
			sttPending = false;
			if (!wasTtsPending) setVoiceMsg("");
		}
		ttsLate = false;
		pendingText = null;
		pendingSpeechTag = "";
		retiredTtsGen = null; // a dead socket will never deliver the retired response
		pendingBlockedPlay = null; // a dead socket leaves no blocked chunk to gesture-resume
		invalidateSpeechSequence(); // a dead socket will never deliver chunked speech either
		deadSpeechChunks = null;
		exitConversation();
		setStatus("off", "disconnected, reconnecting…");
		setTimeout(connect, retryMs);
		retryMs = Math.min(retryMs * 2, 15000);
	};
	ws.onmessage = (e) => handleMessage(e);
}
connect();
const out = document.getElementById("transcript");
// Drag-selecting inside a code/tool box stays inside that box (public/code-selection.js).
attachCodeSelection(out);
const status = document.getElementById("status");
const brandDot = document.getElementById("branddot");
// The header status: text plus a coloured dot (data-state is read by the CSS).
const toastView = createToastView(document.getElementById("toast"), undefined, { politeEl: document.getElementById("toastpolite"), alertEl: document.getElementById("toastalert") });
function toast(text, tone) { toastView.show(text, tone); }
// Per-form status spans (PR1-2): target is the form-status span itself (or a form holding one); the tone colours it via .form-status CSS. Persists (no auto-clear), except pending ("…") texts, which are tracked and cleared on a generic error while final messages persist.
const pendingFormStatusEls = new Set();
function formStatus(target, text, tone = "info") {
	const el = target?.classList?.contains("form-status") ? target : target?.querySelector?.(".form-status");
	if (!el) return;
	el.textContent = text ?? "";
	el.dataset.tone = normalizeMessage(text, tone)?.tone ?? "info";
	if (typeof text === "string" && text.endsWith("…")) pendingFormStatusEls.add(el);
	else pendingFormStatusEls.delete(el);
}
function clearPendingFormStatuses() { for (const el of [...pendingFormStatusEls]) formStatus(el, ""); }
function setStatus(state, label = state === "ok" ? "connected" : state === "error" ? "error" : "connecting…") {
	status.textContent = label;
	status.dataset.state = statusState(state);
	brandDot.dataset.state = status.dataset.state;
	brandDot.title = label;
}
const titleEl = document.getElementById("title");
const BASE_TITLE = document.title.trim() || "Pi Durable";
let tabOpenWorking;
let tabOpenEntry;
let tabOpenConvId = null;
// Chat panel drawer (Phase 4): a body-level aside after #main, outside #top, so focus mode (which
// hides #top) never leaves it stranded — entering focus mode closes it instead (applyFocusMode).
// Defined here, before the focus-mode wiring below, so the on-load applyFocusMode(savedFocusMode,
// false) call can close it without hitting a temporal-dead-zone const. The model chip, context ring,
// elapsed timer, Usage tab and branch/delete footer are wired from these elements below.
const crumbEl = document.getElementById("crumb");
const panelEl = document.getElementById("chatpanel");
const panelBtn = document.getElementById("chatpanelbtn");
const panelCloseBtn = document.getElementById("chatpanelclose");
// Chats drawer (Phase 7 Card 7B): #chats doubles as a phone-only drawer. phoneMq is the single
// viewport helper, used only where JS must know the width (drawer guard, rail + splitter bypass,
// Ctrl+K). Declared here so the load-time focus/rail wiring below can use the drawer safely.
const phoneMq = window.matchMedia("(max-width: 760px)");
const chatsBtn = document.getElementById("chatsbtn");
const chatsClose = document.getElementById("chatsclose");
const tabButtons = [...document.querySelectorAll("[data-chattab]")];
const tabSections = [...document.querySelectorAll("[data-chatpanel]")];
const folderNoteEl = document.getElementById("foldernote");
const openFolderBtn = document.getElementById("openfoldersettings");
const schedCountEl = document.getElementById("schedcount");
const modelChipEl = document.getElementById("modelchip");
const ctxRingEl = document.getElementById("ctxring");
const ringFillEl = document.getElementById("ringfill");
const ctxPctEl = document.getElementById("ctxpcttext");
const usageListEl = document.getElementById("usagelist");
const workingElapsedEl = document.getElementById("workingelapsed");
const branchBtn = document.getElementById("branchchat");
const deleteBtn = document.getElementById("deletechat");
ringFillEl.setAttribute("pathLength", "1");
let lastBranchEntryId = null;
let viewConvId = null;
let openFolder = "";
function setChatTab(name) {
	const active = tabButtons.some((b) => b.dataset.chattab === name) ? name : "options";
	for (const b of tabButtons) {
		const selected = b.dataset.chattab === active;
		b.classList.toggle("active", selected);
		b.setAttribute("aria-selected", String(selected));
		b.tabIndex = selected ? 0 : -1;
	}
	for (const s of tabSections) s.hidden = s.dataset.chatpanel !== active;
}
function openChatPanel(tab = "options") {
	closeChatsDrawer(false);
	panelEl.hidden = false;
	panelBtn.setAttribute("aria-expanded", "true");
	setChatTab(tab || "options");
	panelCloseBtn.focus();
}
function closeChatPanel(restoreFocus = true) {
	panelEl.hidden = true;
	panelBtn.setAttribute("aria-expanded", "false");
	if (restoreFocus) panelBtn.focus();
}
// Chats drawer (Phase 7 Card 7B, D2/D4): mirrors the chat panel above — body.chats-open gates the
// 760px drawer CSS, opening closes the chat panel (and vice versa in openChatPanel), Close/Esc
// restore focus to the toggle, and opening is a no-op above phone width.
function openChatsDrawer() {
	if (!phoneMq.matches) return;
	if (!panelEl.hidden) closeChatPanel(false);
	document.body.classList.add("chats-open");
	chatsBtn.setAttribute("aria-expanded", "true");
	chatsClose.focus();
}
function closeChatsDrawer(restoreFocus = true) {
	document.body.classList.remove("chats-open");
	chatsBtn.setAttribute("aria-expanded", "false");
	if (restoreFocus) chatsBtn.focus();
}
panelBtn.onclick = () => { if (panelEl.hidden) openChatPanel(); else closeChatPanel(true); };
panelCloseBtn.onclick = () => closeChatPanel(true);
chatsBtn.onclick = () => { if (document.body.classList.contains("chats-open")) closeChatsDrawer(true); else openChatsDrawer(); };
chatsClose.onclick = () => closeChatsDrawer(true);
for (const b of tabButtons) {
	b.onclick = () => setChatTab(b.dataset.chattab);
	b.addEventListener("keydown", (e) => {
		const index = tabButtons.indexOf(b);
		let nextIndex = null;
		if (e.key === "ArrowRight") nextIndex = (index + 1) % tabButtons.length;
		else if (e.key === "ArrowLeft") nextIndex = (index - 1 + tabButtons.length) % tabButtons.length;
		else if (e.key === "Home") nextIndex = 0;
		else if (e.key === "End") nextIndex = tabButtons.length - 1;
		else return;
		e.preventDefault();
		const target = tabButtons[nextIndex];
		setChatTab(target.dataset.chattab);
		target.focus();
	});
}
openFolderBtn.onclick = () => { if (openFolder) openWorkspace(openFolder); };
const chatList = document.getElementById("chatlist");
const chatSearch = document.getElementById("chatsearch");
const sideVersion = document.getElementById("sideversion");
const railBtn = document.getElementById("railbtn");
const railNew = document.getElementById("railnew");
// Settings Folders nav (Card 4C; was a <select> picker): these MUST be initialized here, above
// renderChats' first synchronous call (the init-time applyRail -> renderChats further down runs
// before the other ws consts), because renderChats rebuilds the per-folder nav buttons via
// syncFolderNav() on every render, including that first one. syncFolderNav therefore touches
// only these declarations (plus lastGroups, set by renderChats next to lastChats) and no later
// ws const — showSettingsSection/loadWorkspace are referenced only inside click handlers, which
// run long after those consts exist.
let wsFolder = null;
const wsFolderNav = document.getElementById("wsfoldernav");
const wsFolderBody = document.getElementById("wsfolderbody");
const wsFolderEmpty = document.getElementById("wsfolderempty");
let lastGroups = [];
function folderNavButton(folder, foldersShown) {
	const btn = document.createElement("button");
	btn.type = "button";
	btn.dataset.section = "folders";
	btn.dataset.folder = folder;
	btn.textContent = folder;
	btn.classList.toggle("active", foldersShown && folder === wsFolder);
	btn.onclick = () => { wsFolder = folder; showSettingsSection("folders"); loadWorkspace(folder); };
	return btn;
}
function syncFolderNav() {
	if (!wsFolderNav) return;
	const folders = settingsFolderOptions(lastGroups);
	const foldersShown = document.querySelector('.settings-panel[data-panel="folders"]')?.hidden === false;
	wsFolderNav.textContent = "";
	if (folders.length === 0) wsFolder = null;
	for (const folder of folders) wsFolderNav.appendChild(folderNavButton(folder, foldersShown));
	if (wsFolder && !folders.includes(wsFolder)) {
		// wsFolder is set but not yet among the rebuilt folders (a rename whose new name has
		// not arrived in a chats update yet): show it as a temporary nav button until the next
		// renderChats rebuilds the nav with the new name.
		const btn = folderNavButton(wsFolder, foldersShown);
		btn.dataset.folder = wsFolder;
		wsFolderNav.appendChild(btn);
	}
	if (wsFolder) {
		wsFolderBody.hidden = false;
		wsFolderEmpty.hidden = true;
	} else {
		wsFolderBody.hidden = true;
		wsFolderEmpty.hidden = false;
	}
}
// Folder-row \u22ef menu (Card 4C): one document click/keydown pair (registered once here, like the
// chat panel's outside-click/Esc handling further down) closes whichever row menu is open; the
// menu toggle/item handlers in renderChats open and close their own row's menu.
function closeOpenFolderMenu(restoreFocus = false) {
	const menu = document.querySelector(".folder-menu:not([hidden])");
	if (!menu) return;
	menu.hidden = true;
	const btn = menu.closest(".folder-morewrap")?.querySelector(".folder-more");
	btn?.setAttribute("aria-expanded", "false");
	if (restoreFocus) btn?.focus();
}
document.addEventListener("click", (e) => {
	if (document.querySelector(".folder-menu:not([hidden])") && !(e.target instanceof Element && e.target.closest(".folder-morewrap"))) closeOpenFolderMenu(false);
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeOpenFolderMenu(true); });
let openId = null;
let mainChatId = null;
// Footer Delete (Phase 4): hidden for the main chat (the server refuses it too) and before any chat
// is open; refreshed wherever openId/mainChatId change (the open and chats handlers below).
function refreshDeleteChatBtn() {
	deleteBtn.hidden = !(openId !== null && mainChatId !== null && openId !== mainChatId);
}
branchBtn.onclick = async () => {
	if (lastBranchEntryId === null) return;
	const entryId = lastBranchEntryId;
	if (!(await confirmAction({ title: "Branch this chat?", body: "The new chat gets the history up to and including this message, and you switch to it. Files and folder stay shared.", confirmLabel: "Branch" }))) return;
	sendMsg({ type: "chat.fork", entryId });
};
deleteBtn.onclick = async () => {
	if (openId === null) return;
	const id = openId;
	if (!(await confirmAction({ title: "Delete this chat?", body: "It is hidden from the sidebar. Its history is kept on the server.", confirmLabel: "Delete", danger: true }))) return;
	sendMsg({ type: "chat.delete", conversationId: id });
};
// Last open chat (this browser only): every server-confirmed open is saved, and on a page load the
// saved chat is reopened once the first chat list confirms it still exists (public/last-chat.js).
// While a restore is pending, an `open` does not save: the server auto-opens the main chat on each
// new socket, and that must not clobber the saved chat before the restore decision runs.
function readSavedLastChat() {
	try { return parseLastChatId(localStorage.getItem(LAST_CHAT_KEY)); } catch { return null; }
}
let pendingRestoreId = readSavedLastChat();
let restorePending = pendingRestoreId !== null;
function saveLastChat(id) {
	if (id === null || id === undefined) return;
	try { localStorage.setItem(LAST_CHAT_KEY, String(id)); } catch { /* storage may be blocked; the chat still opens */ }
}
function forgetLastChat() {
	try { localStorage.removeItem(LAST_CHAT_KEY); } catch { /* storage may be blocked */ }
}

function blockText(content) {
	if (typeof content === "string") return content;
	return (content ?? []).map((b) => (b.type === "text" ? b.text : b.type === "image" ? "[image]" : "")).join("");
}

// Codemode result details (pi-durable CodemodeToolDetails): `details.calls` lists each nested
// call the script made as {name, status, error?} in call order. One compact line per call.
function codemodeCallLines(details) {
	const calls = details && Array.isArray(details.calls) ? details.calls : [];
	const lines = [];
	for (const call of calls) {
		if (!call || typeof call !== "object" || typeof call.name !== "string" || !call.name) continue;
		const status = typeof call.status === "string" && call.status ? ` (${call.status})` : "";
		const error = typeof call.error === "string" && call.error ? ` — ${call.error}` : "";
		lines.push(`${call.name}${status}${error}`);
	}
	return lines;
}

// Each entry holds zero or more messages. One display item per message part.
function items(entry) {
	if (isReviewContinuation(entry) || isKeepGoingContinuation(entry) || isTurnLimitContinuation(entry)) return [];
	const pill = pillFor(entry);
	if (pill) return [{ cls: "pill", pill, text: pill.text }];
	const msgs = Array.isArray(entry.model) ? entry.model : [];
	if (msgs.length === 0) return [{ cls: "other", label: "System event", text: "" }];
	const result = [];
	for (const [msgIndex, msg] of msgs.entries()) {
		if (msg.role === "system") continue;
		if (msg.role === "user") {
			result.push({ cls: "user", label: "you", text: blockText(msg.content) });
		} else if (msg.role === "toolResult" || msg.role === "tool") {
			const err = msg.isError ? " (error)" : "";
			const text = blockText(msg.content);
			// Subagent visibility: a delegate result is labelled with its role and outcome, and carries
			// its child chat id (msg.details, with the older "child chat N" text as fallback) so the row
			// can offer Open subagent. Details-less results (e.g. unknown role) keep the generic row.
			const dinfo = msg.toolName === "delegate" ? delegateResultInfo(msg.details, msg.isError, text) : null;
			if (dinfo) result.push({ cls: msg.isError ? "tool-error" : "tool-result", label: delegateResultLabel(dinfo), text, key: `${entry.id}:${result.length}`, delegate: dinfo, tool: msg.toolName ?? "", ok: !msg.isError });
			else if (msg.toolName === "codemode" && codemodeCallLines(msg.details).length > 0) {
				// Codemode visibility: the closed row summarises the script's nested calls and the
				// expanded body appends them after the script output (details.calls, in call order).
				const calls = codemodeCallLines(msg.details);
				const callsText = `codemode calls:\n${calls.join("\n")}`;
				const body = text ? `${text}\n\n${callsText}` : callsText;
				result.push({ cls: msg.isError ? "tool-error" : "tool-result", label: `result codemode${err}`, text: body, sum: calls.join(", "), key: `${entry.id}:${result.length}`, tool: msg.toolName ?? "", ok: !msg.isError });
			} else result.push({ cls: msg.isError ? "tool-error" : "tool-result", label: `result ${msg.toolName ?? ""}${err}`, text, key: `${entry.id}:${result.length}`, tool: msg.toolName ?? "", ok: !msg.isError });
		} else {
			for (const b of Array.isArray(msg.content) ? msg.content : [{ type: "text", text: String(msg.content ?? "") }]) {
				if (b.type === "text" && b.text) result.push({ cls: "assistant", label: "claude", text: b.text, speak: true });
				else if (b.type === "toolCall") {
					// Subagent visibility: a delegate call is labelled with its role and summarised by its
					// task text, not the JSON arguments blob. The full arguments stay as the row body.
					const cinfo = b.name === "delegate" ? delegateCallInfo(b.arguments) : null;
					if (cinfo) result.push({ cls: "tool-call", label: delegateCallLabel(cinfo), text: JSON.stringify(b.arguments ?? {}), sum: cinfo.task, key: `${entry.id}:${result.length}`, tool: b.name, args: b.arguments ?? {}, durationMs: msg.durationMs, msgKey: `${entry.id}:${msgIndex}` });
					else result.push({ cls: "tool-call", label: `call ${b.name}`, text: JSON.stringify(b.arguments ?? {}), key: `${entry.id}:${result.length}`, tool: b.name, args: b.arguments ?? {}, durationMs: msg.durationMs, msgKey: `${entry.id}:${msgIndex}` });
				}
			}
		}
	}
	return result;
}

// Branch button on user and Claude messages: forks the chat up to and including that entry.
// Styled confirm dialog (PR1-3): one modal for every former native dialog; wired once here.
const confirmAction = createConfirmAction({
	dialog: document.getElementById("confirmdlg"),
	title: document.getElementById("confirmtitle"),
	body: document.getElementById("confirmbody"),
	inputRow: document.getElementById("confirmrow"),
	inputLabel: document.getElementById("confirmlabel"),
	input: document.getElementById("confirminput"),
	ok: document.getElementById("confirmok"),
	cancel: document.getElementById("confirmcancel"),
});
// Notice above the transcript when the newest run ended without an answer (for example the turn limit).
// Dedupe and expiry live in message-view.js: per-view re-sends of the shown notice keep the original
// timer, dismissed/expired FAILURE notices stay dismissed (transients just hide), and click dismisses
// the current notice.
let shownNoticeKey = null;
let shownNoticeKind = null;
let shownNoticeConversationId = null;
const dismissedNoticeKeys = new Set();
let noticeTimer = null;
function showNotice(text, kind = "transient", conversationId) {
	const el = document.getElementById("notice");
	const key = noticeKey(kind, conversationId, text);
	const action = noticeAction(key, shownNoticeKey, dismissedNoticeKeys);
	if (action === "clear") {
		shownNoticeKey = null;
		shownNoticeKind = null;
		shownNoticeConversationId = null;
		if (noticeTimer !== null) { clearTimeout(noticeTimer); noticeTimer = null; }
		el.textContent = "";
		el.title = "";
		el.hidden = true;
		if (kind === "failure") forgetDismissedFor(dismissedNoticeKeys, kind, conversationId);
		else dismissedNoticeKeys.clear();
		return;
	}
	if (action === "suppress") {
		if (shownNoticeKey && shownNoticeKind === "failure" && shownNoticeConversationId !== (conversationId ?? null)) {
			shownNoticeKey = null;
			shownNoticeKind = null;
			shownNoticeConversationId = null;
			if (noticeTimer !== null) { clearTimeout(noticeTimer); noticeTimer = null; }
			el.textContent = "";
			el.title = "";
			el.hidden = true;
		}
		return;
	}
	if (action === "keep") return;
	if (noticeTimer !== null) { clearTimeout(noticeTimer); noticeTimer = null; }
	shownNoticeKey = key;
	shownNoticeKind = kind;
	shownNoticeConversationId = conversationId ?? null;
	el.textContent = text;
	el.title = "Click to dismiss";
	el.hidden = false;
	noticeTimer = setTimeout(() => {
		if (shownNoticeKey === key) {
			if (kind === "failure") dismissedNoticeKeys.add(key);
			shownNoticeKey = null;
			shownNoticeKind = null;
			shownNoticeConversationId = null;
			noticeTimer = null;
			el.textContent = "";
			el.title = "";
			el.hidden = true;
		}
	}, messageDuration(kind));
}
function dismissNotice() {
	if (!shownNoticeKey) return;
	if (shownNoticeKind === "failure") dismissedNoticeKeys.add(shownNoticeKey);
	shownNoticeKey = null;
	shownNoticeKind = null;
	shownNoticeConversationId = null;
	if (noticeTimer !== null) { clearTimeout(noticeTimer); noticeTimer = null; }
	const el = document.getElementById("notice");
	el.textContent = "";
	el.title = "";
	el.hidden = true;
}
document.getElementById("notice")?.addEventListener("click", dismissNotice);

// Working indicator: shown from the server's `working` label on each view (pi.live.run), with a
// client-side elapsed stamp (Phase 4 D7): stamped only on the idle->busy edge, so label changes while
// busy keep counting; cleared on busy->idle and on conversation change (the view handler below —
// the server sends the initial view BEFORE open, so resetting in the open handler would wipe both).
// This is also the one place the composer swaps Send <-> Queue with body.busy (Phase 3, D4): while busy,
// the form submit queues a follow-up, so the button reads Queue.
let workingSince = null;
let workingTimer = null;
let lastWorkingDetail = null;
let lastWorkingBusy = false;
let workingDetailOpen = false;
function resetWorkingTimer() {
	workingSince = null;
	if (workingTimer !== null) { clearInterval(workingTimer); workingTimer = null; }
	workingDetailOpen = false;
	workingElapsedEl.textContent = "";
	// Conversation change is this function's only call site (the view handler), so a switch
	// of chat also ends any voice conversation: it must not listen or speak in the new chat.
	exitConversation();
}
function showWorking(label) {
	const el = document.getElementById("working");
	const text = workingText(label);
	el.hidden = !text;
	const wasBusy = document.body.classList.contains("busy"); // busy->idle edge detection for the thinking grace (below)
	// Steer and Stop are only shown while a run is in progress (CSS: body:not(.busy)).
	document.body.classList.toggle("busy", !!text);
	const busy = !!text;
	if (busy && workingSince === null) {
		workingSince = Date.now();
		workingElapsedEl.textContent = `· ${formatElapsed(Date.now() - workingSince)}`;
		workingTimer = setInterval(() => {
			if (workingSince === null) return;
			workingElapsedEl.textContent = `· ${formatElapsed(Date.now() - workingSince)}`;
		}, 1000);
	} else if (!busy) {
		workingSince = null;
		if (workingTimer !== null) { clearInterval(workingTimer); workingTimer = null; }
		workingElapsedEl.textContent = "";
		if (wasBusy) armConvoThinkingGrace(); // busy->idle edge: (re)arm the thinking-strand grace (self-guarded to the thinking phase)
	}
	const sendBtn = document.getElementById("send");
	const sendLabel = document.getElementById("sendlabel");
	if (sendLabel) sendLabel.textContent = busy ? "Queue" : "Send";
	if (sendBtn) {
		sendBtn.setAttribute("aria-label", busy ? "Queue" : "Send");
		sendBtn.title = busy ? "Queue a follow-up after the current answer. Enter queues; Shift+Enter starts a new line." : "Send. Waits until Claude finishes the current answer. Enter sends; Shift+Enter starts a new line.";
	}
	if (text) document.getElementById("workingtext").textContent = text;
}
function renderWorkingDetail() {
	const button = document.getElementById("workingtext");
	const pre = document.getElementById("workingdetail");
	const text = workingDetailText(lastWorkingDetail);
	const enabled = lastWorkingBusy && text !== null;
	const open = enabled && workingDetailOpen;
	button.disabled = !enabled;
	pre.hidden = !open;
	button.setAttribute("aria-expanded", String(open));
	const next = text ?? "";
	if (pre.textContent !== next) pre.textContent = next;
}
function showWorkingDetail(detail, busy) {
	lastWorkingDetail = detail;
	lastWorkingBusy = busy;
	if (!busy) workingDetailOpen = false;
	renderWorkingDetail();
}

// Footer statistics under the composer (cost, tokens, cache hit rate, context fill), from the server's
// per-view stats payload; hidden until the chat has billed usage or context to show. The ctx percentage
// is its own span so it can be coloured by nudge level (ctxpct-gentle/ctxpct-emergency in index.html);
// the thresholds come from the payload (server-sourced from the nudge levels), not hardcoded here.
function showChatStats(stats) {
	const el = document.getElementById("chatstats");
	const shown = chatStatsText(stats);
	el.title = shown?.title ?? "";
	el.hidden = !shown;
	el.replaceChildren();
	if (!shown) return;
	for (const seg of shown.segments ?? [{ text: shown.text }]) {
		const span = document.createElement("span");
		span.textContent = seg.text;
		if (seg.level) {
			span.dataset.contextLevel = seg.level;
			if (seg.level !== "ok") span.className = `ctxpct-${seg.level}`;
		}
		el.append(span);
	}
}

// Header model chip (Phase 4 D5): the effective model from the server's per-view model field, hidden
// until a usable modelId is known; clicking it opens the chat panel on Options.
function showModelChip(model, thinking) {
	const text = modelChipText(model, thinking);
	modelChipEl.hidden = text === null;
	modelChipEl.textContent = text ?? "";
}
modelChipEl.onclick = () => openChatPanel("options");

// Header context ring (Phase 4 D6): fraction/pct/level from public/header-view.js; hidden without a
// usable context fill. The dasharray uses pathLength=1 (set once where ringFillEl is read above), so
// the fill is `${fraction} 1`; lvl-attn/lvl-err carry the 60%/90% colours. Clicking opens Usage.
function showContextRing(stats) {
	const ring = contextRing(stats);
	if (ring.fraction === null) { ctxRingEl.hidden = true; return; }
	ctxRingEl.hidden = false;
	ctxPctEl.textContent = ring.pctText;
	ringFillEl.style.strokeDasharray = `${ring.fraction} 1`;
	ringFillEl.classList.remove("lvl-attn", "lvl-err");
	if (ring.level === "attn") ringFillEl.classList.add("lvl-attn");
	else if (ring.level === "err") ringFillEl.classList.add("lvl-err");
	ctxRingEl.setAttribute("aria-label", `Context ${ring.pctText} used${ring.level === "attn" ? ", getting low" : ring.level === "err" ? ", very low" : ""}`);
}
ctxRingEl.onclick = () => openChatPanel("usage");

// Usage tab (Phase 4 D8): plain label/value rows from public/header-view.js, textContent only.
function renderUsage(stats) {
	const rows = usageRows(stats);
	usageListEl.textContent = "";
	if (!rows.length) {
		const p = document.createElement("p");
		p.className = "muted";
		p.textContent = "No usage yet for this chat.";
		usageListEl.appendChild(p);
		return;
	}
	for (const row of rows) {
		const div = document.createElement("div");
		div.className = "usage-row";
		const label = document.createElement("span");
		label.className = "usage-label";
		label.textContent = row.label;
		const value = document.createElement("span");
		value.className = "usage-value";
		value.textContent = row.value;
		div.append(label, value);
		usageListEl.appendChild(div);
	}
}

// Question cards above the form: one per open ask_user question. Keys already answered stay disabled until the view drops them.
const answered = new Set();
let lastQuestions = [];
// Live unanswered questions with their option buttons, rebuilt by renderQuestions on every view, so the
// global 1-3 key handler below can answer the first unanswered card without re-reading the DOM.
let liveQuestions = [];
// Browser notifications (BN): dedupe keys already notified this page session; forgotten when a key departs.
const notifiedKeys = new Set();
const questionsEl = document.getElementById("questions");
const pushesEl = document.getElementById("pushes");
const dockEl = document.getElementById("dock");
const dockheadEl = document.getElementById("dockhead");
const dockAnnounceEl = document.getElementById("dockannounce");
const announcedDockKeys = new Set();
// Queued-message cards above the form: messages sent while a run is busy, until they join the transcript.
let lastQueued = [];
const queuedEl = document.getElementById("queued");
// Running-subagent lines above the composer: one indented line per parked delegate call in the open
// chat (server `subagents` on every view), like a forked chat indented under its parent in the
// sidebar but with the subagent indent icon (SUBAGENT_ICON, not the fork ↳). Empty (hidden)
// whenever no subagent is running.
const subagentsEl = document.getElementById("subagents");
// Child-chat banner above the transcript (Card 4E): shown by the open handler when the server
// reports this chat is a delegate child ({role,parentId} from the spawn), with a way back.
const subagentBannerEl = document.getElementById("subagentbanner");
const subagentBannerTextEl = document.getElementById("subagentbannertext");
let subagentParentId = null;
document.getElementById("subagentparent").onclick = () => {
	const msg = openSubagentMessage(subagentParentId);
	if (msg) sendMsg(msg);
};
// Approval cards for github_push: one per waiting push. Nothing is pushed until Approve is clicked.
const decided = new Set();
let lastPushes = [];
function renderPushes(pushes) {
	pushesEl.querySelectorAll(".push-card").forEach((el) => el.remove());
	for (const p of pushes ?? []) {
		if (decided.has(p.key)) continue;
		const card = document.createElement("div");
		card.className = "question push-card card-push";
		const head = document.createElement("div");
		head.className = "question-text";
		head.textContent = pushSummaryLine(p);
		card.appendChild(head);
		if (p.reason) {
			const why = document.createElement("div");
			why.className = "question-hint";
			why.textContent = `Reason: ${p.reason}`;
			card.appendChild(why);
		}
		const list = document.createElement("pre");
		list.className = "push-list";
		list.textContent = [...(p.commits ?? []).map(commitLine), "", ...(p.files ?? []).map(fileLine)].join("\n");
		card.appendChild(list);
		const row = document.createElement("div");
		row.className = "question-options";
		for (const [label, approve, allowAlways] of PUSH_CHOICES) {
			if (allowAlways && p.branch === "main") continue; // main always asks: no Allow always choice
			const b = document.createElement("button");
			b.type = "button";
			b.className = approve ? "btn btn-primary" : "btn btn-danger";
			b.textContent = label;
			if (allowAlways) b.title = "Later pushes from chats in this folder to branches other than main are sent without a card. Main always asks. Change it in Folder settings.";
			b.onclick = () => {
				const msg = pushDecisionMessage(p, approve, allowAlways);
				if (!msg) return;
				decided.add(p.key);
				sendMsg(msg);
				renderPushes(lastPushes);
			};
			row.appendChild(b);
		}
		card.appendChild(row);
		pushesEl.prepend(card);
	}
}
// Shows the given notifications (BN/QN1); clicking one focuses the window and opens its chat.
function fireNotifications(list, chatId) {
	for (const n of list) {
		try {
			const notification = new Notification(n.title, { body: n.body, tag: n.tag });
			notifiedKeys.add(n.dedupeKey);
			// Stay up for the kind's duration (1 minute for awaiting-response alerts), then close.
			// The browser Notification API has no duration option, and an OS may still dismiss
			// sooner on its own — this timer only guarantees close() at the deadline.
			const dismissMs = Number.isFinite(n.durationMs) && n.durationMs > 0 ? n.durationMs : durationForKind(n.kind);
			const dismiss = setTimeout(() => { try { notification.close(); } catch {} }, dismissMs);
			notification.onclick = () => {
				clearTimeout(dismiss);
				window.focus();
				if (chatId != null && chatId !== openId) sendMsg({ type: "chat.open", conversationId: chatId });
				notification.close();
			};
			// QN6: a failure after creation (browser/OS refuses display) fires onerror, not the
			// constructor catch — surface it too, and release the dedupe key so a later attention
			// update that counts the item as newly appeared can retry instead of staying silent.
			notification.onerror = (event) => {
				clearTimeout(dismiss);
				console.warn("notification error:", event, n.dedupeKey);
				notifiedKeys.delete(n.dedupeKey);
				toast("A browser notification could not be delivered — check this site's notification permission and your browser/OS notification settings (Focus / Do Not Disturb).", "error");
			};
		} catch (err) {
			// QN4: never swallow this silently — a throwing constructor is exactly the failure that
			// made live alerts vanish with no trace. The dedupe key is not burned, and the status
			// line tells the user where to look (site permission / browser / OS notification settings).
			console.warn("notification failed:", err);
			toast("A browser notification could not be displayed — check this site's notification permission and your browser/OS notification settings (Focus / Do Not Disturb).", "error");
		}
	}
}
// Shows one browser notification per newly pending question/push while the user is not looking at this
// chat (BN1 rules in notify-view.js). Called on every view, before lastQuestions/lastPushes advance.
function notifyPending(prevQuestions, prevPushes, currQuestions, currPushes) {
	const live = liveKeys(currQuestions, currPushes);
	for (const k of attentionLiveKeys(attentionById)) live.add(k); // QN1: background keys stay deduped too
	for (const k of [...notifiedKeys]) if (!live.has(k)) notifiedKeys.delete(k);
	if (!notifyBox.checked || !("Notification" in window) || Notification.permission !== "granted") return;
	fireNotifications(notificationsFor({
		prevQuestions, prevPushes, currQuestions, currPushes,
		alreadyNotified: notifiedKeys,
		permission: Notification.permission,
		enabled: notifyBox.checked,
		hidden: document.hidden,
		focused: document.hasFocus(),
		chatTitle: titleEl.textContent,
	}), openId);
}
// One indented line per running subagent (indent icon + role/task text, from delegate-view.js)
// with an Open button inline on the same line. Rebuilt from every view, like the queued cards;
// hidden when none are running.
function renderSubagents(list, counts) {
	subagentsEl.textContent = "";
	const rows = (Array.isArray(list) ? list : []).filter((s) => s && typeof s === "object");
	subagentsEl.hidden = rows.length === 0;
	// Card 4F: app-wide slot usage line, only when this chat has rows (counts are process-global).
	const countsText = rows.length > 0 ? subagentCountsText(counts) : null;
	if (countsText) {
		const countsLine = document.createElement("div");
		countsLine.className = "subagent-line subagent-counts";
		countsLine.textContent = countsText;
		countsLine.title = "Delegate slots are app-wide, across all chats.";
		subagentsEl.appendChild(countsLine);
	}
	for (const s of rows) {
		const line = document.createElement("div");
		line.className = "subagent-line";
		const icon = document.createElement("span");
		icon.className = "subagent-icon";
		icon.textContent = SUBAGENT_ICON;
		icon.setAttribute("aria-hidden", "true");
		line.appendChild(icon);
		const head = document.createElement("span");
		head.className = "subagent-text";
		head.textContent = runningSubagentText(s);
		line.appendChild(head);
		const msg = openSubagentMessage(s.conversationId);
		if (msg) {
			const open = document.createElement("button");
			open.type = "button";
			open.className = "btn-ghost btn-sm";
			open.textContent = "Open subagent";
			open.title = `Open the subagent's chat (chat ${s.conversationId}). Reopen this chat from the sidebar.`;
			open.onclick = () => sendMsg(msg);
			line.appendChild(open);
		}
		const cancelMsg = cancelSubagentMessage(s.conversationId);
		if (cancelMsg) {
			const cancel = document.createElement("button");
			cancel.type = "button";
			cancel.className = "btn btn-sm btn-danger";
			cancel.textContent = "Cancel";
			cancel.title = `Cancel this subagent (chat ${s.conversationId}).`;
			cancel.onclick = () => { sendMsg(cancelMsg); cancel.disabled = true; cancel.textContent = "Cancelling…"; };
			line.appendChild(cancel);
		}
		subagentsEl.appendChild(line);
	}
}
function renderQueued(queued) {
	queuedEl.querySelectorAll(".queued-card").forEach((el) => el.remove());
	for (const card of queuedCards(queued)) {
		const box = document.createElement("div");
		box.className = "question queued-card card-queued";
		const head = document.createElement("div");
		head.className = "question-hint";
		head.textContent = card.label;
		const body = document.createElement("div");
		body.className = "queued-text";
		body.textContent = card.text;
		box.append(head, body);
		// Deleting withdraws this one queued message before it joins the run. The card stays (button disabled)
		// until the server's next view drops it from `queued`; if it landed first, that view shows it in the
		// transcript instead and the click simply has no effect. A follow-up card (kind "followUp") also gets
		// Steer now beside Delete: it asks the server to steer this queued message after the current step
		// instead of waiting for the answer (Card 3C resubmits the full server-side text by id). Steer cards
		// already join after the step and delegate reports carry no id, so neither gets a Steer now button.
		// A delegate report held behind an explicit Stop (bug E) instead gets Deliver now, first in the
		// row: it asks the server to deliver the held inbox and start a new run. The flag is per-item in
		// msg.queued, so no client state is kept here.
		const msg = queuedDeleteMessage(card.id);
		const steerNowMsg = card.kind === "followUp" ? queuedSteerNowMessage(card.id) : null;
		const deliverMsg = queuedDeliverNowMessage(card);
		if (msg || steerNowMsg || deliverMsg) {
			const row = document.createElement("div");
			row.className = "queued-actions";
			let del = null;
			let steerNow = null;
			let deliverNow = null;
			if (deliverMsg) {
				const deliverBtn = document.createElement("button");
				deliverBtn.type = "button";
				deliverBtn.className = "btn btn-sm queued-deliver-now btn-primary";
				deliverBtn.textContent = "Deliver now";
				deliverBtn.title = "Deliver the held subagent response and start a new run";
				deliverBtn.setAttribute("aria-label", "Deliver the held subagent response and start a new run");
				deliverBtn.onclick = () => {
					deliverBtn.disabled = true;
					deliverBtn.textContent = "Delivering…";
					sendMsg(deliverMsg);
				};
				deliverNow = deliverBtn;
			}
			if (steerNowMsg) {
				const steerBtn = document.createElement("button");
				steerBtn.type = "button";
				steerBtn.className = "btn btn-sm queued-steer-now";
				steerBtn.textContent = "Steer now";
				steerBtn.title = "Steer this queued message into the current answer, after the current step";
				steerBtn.setAttribute("aria-label", "Steer this queued message into the current answer, after the current step");
				steerBtn.onclick = () => {
					steerBtn.disabled = true;
					if (del) del.disabled = true;
					steerBtn.textContent = "Steering…";
					sendMsg(steerNowMsg);
				};
				steerNow = steerBtn;
			}
			if (msg) {
				const delBtn = document.createElement("button");
				delBtn.type = "button";
				delBtn.className = "btn btn-sm queued-delete btn-danger";
				delBtn.textContent = "Delete";
				delBtn.title = "Delete this queued message — it will not be sent";
				delBtn.setAttribute("aria-label", "Delete this queued message — it will not be sent");
				delBtn.onclick = () => {
					delBtn.disabled = true;
					delBtn.textContent = "Deleting…";
					if (steerNow) steerNow.disabled = true;
					sendMsg(msg);
				};
				del = delBtn;
			}
			if (deliverNow) row.appendChild(deliverNow);
			if (steerNow) row.appendChild(steerNow);
			if (del) row.appendChild(del);
			box.appendChild(row);
		}
		queuedEl.appendChild(box);
	}
}
function renderQuestions(questions) {
	questionsEl.querySelectorAll(".question:not(.push-card)").forEach((el) => el.remove());
	liveQuestions = [];
	for (const q of questions ?? []) {
		const card = document.createElement("div");
		card.className = "question card-question";
		const text = document.createElement("div");
		text.className = "question-text";
		text.textContent = q.question;
		const hint = document.createElement("div");
		hint.className = "question-hint";
		hint.textContent = questionHint(q);
		const choices = document.createElement("div");
		choices.className = "question-options";
		const field = document.createElement("div");
		field.className = "question-own";
		const input = document.createElement("input");
		input.type = "text";
		input.maxLength = 2000;
		input.placeholder = "Your own answer";
		input.setAttribute("aria-label", "Your own answer");
		const send = document.createElement("button");
		send.className = "btn btn-primary";
		send.textContent = "Send answer";
		const note = document.createElement("div");
		note.className = "question-note";
		const sendAnswer = (text) => {
			const msg = answerMessage(q, text);
			if (!msg) return;
			answered.add(q.key);
			sendMsg(msg);
			note.textContent = "Sent.";
			card.classList.add("done");
			for (const el of card.querySelectorAll("button, input")) el.disabled = true;
		};
		const optionButtons = [];
		const keyPrefixes = ["1 · ", "2 · ", "3 · "];
		let optionIndex = 0;
		for (const option of q.options ?? []) {
			const b = document.createElement("button");
			b.className = "btn option";
			b.textContent = (keyPrefixes[optionIndex] ?? "") + option;
			optionIndex++;
			b.onclick = () => sendAnswer(option);
			optionButtons.push(b);
			choices.appendChild(b);
		}
		send.onclick = () => sendAnswer(input.value);
		input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); sendAnswer(input.value); } };
		field.append(input, send);
		card.append(text, hint, choices, field, note);
		if (answered.has(q.key)) {
			card.classList.add("done");
			for (const el of card.querySelectorAll("button, input")) el.disabled = true;
			note.textContent = "Sent.";
		} else {
			liveQuestions.push({ question: q, optionButtons });
		}
		questionsEl.appendChild(card);
	}
}
// Question digit keys (Phase 3): 1-3 answer the first unanswered question's matching option, whose
// button label carries the same number prefix. Guarded so typing anywhere editable (the composer's
// textarea, a question's own-answer input, settings fields), modifier shortcuts and key-repeat never
// answer a question; preventDefault only when a click actually happens.
document.addEventListener("keydown", (e) => {
	if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
	if (document.querySelector("dialog[open]")) return;
	if (!["1", "2", "3"].includes(e.key)) return;
	const target = e.target;
	if (target instanceof Element && (target.closest("input, textarea, select, [contenteditable]") || target.isContentEditable)) return;
	const live = liveQuestions.find((entry) => !answered.has(entry.question.key));
	if (!live || optionForKey(live.question, e.key) === null) return;
	const button = live.optionButtons[Number(e.key) - 1];
	if (!button || button.disabled) return;
	e.preventDefault();
	button.click();
});
// Needs-you dock heading/visibility (Phase 3): the header counts only questions + pushes waiting for
// the user; the dock itself shows whenever any of its four strips has content.
function renderDock(questions, pushes, queued, subagents) {
	const header = dockHeaderText(waitingCount({ questions, pushes }));
	dockheadEl.textContent = header ?? "";
	dockheadEl.hidden = header === null;
	dockEl.hidden = ![questions, pushes, queued, subagents].some((list) => Array.isArray(list) && list.length > 0);
	// PR8-3: announce only newly pending items through the sr-only live region (never focus here).
	// Keys are namespaced (`q:`/`p:`) so a question key can never collide with a push key.
	const pendingQuestions = (Array.isArray(questions) ? questions : []).filter((q) => q && !answered.has(q.key));
	const pendingPushes = (Array.isArray(pushes) ? pushes : []).filter((p) => p && !decided.has(p.key));
	const pendingEntries = [
		...pendingQuestions.map((q) => ({ key: `q:${q.key}`, text: q.question })),
		...pendingPushes.map((p) => ({ key: `p:${p.key}`, text: pushSummaryLine(p) })),
	];
	const pending = new Set(pendingEntries.map((entry) => entry.key));
	for (const k of [...announcedDockKeys]) if (!pending.has(k)) announcedDockKeys.delete(k);
	const newly = pendingEntries.filter((entry) => !announcedDockKeys.has(entry.key));
	if (newly.length > 0) {
		const N = waitingCount({ questions: pendingQuestions, pushes: pendingPushes });
		dockAnnounceEl.textContent = "";
		dockAnnounceEl.textContent = `Waiting for you · ${N}: ${newly[0].text}`;
		for (const entry of newly) announcedDockKeys.add(entry.key);
	}
}

// Auto-scroll: the transcript follows the newest text until the person scrolls up (public/scroll-follow.js).
let follow = true;
let lastTop = 0;
out.addEventListener("scroll", () => {
	follow = followAfterScroll(follow, { lastTop, scrollTop: out.scrollTop, clientHeight: out.clientHeight, scrollHeight: out.scrollHeight });
	lastTop = out.scrollTop;
});

// Tool blocks the reader has expanded. Keys are entry id and position, so an expanded block stays open when the transcript is rebuilt.
const openTools = new Set();
// Runs the reader has expanded. Keys are the first tool item key of the run, as for openTools.
const runOpen = new Set();
// Incremental transcript blocks (public/block-cache.js): entry boxes and runs are reused across views
// while their signature is unchanged, so open details, focus, selection and listeners survive a re-render.
const blockCache = createBlockCache();
let blockCacheConversationId = null;

// One tool call or result: a one-line row that opens to the full text.
function renderToolRow(it) {
	const row = document.createElement("details");
	row.className = `tool ${it.cls}`;
	const head = document.createElement("summary");
	const kind = document.createElement("span");
	kind.className = "tool-kind";
	kind.textContent = it.label;
	const sum = document.createElement("span");
	sum.className = "tool-sum";
	sum.textContent = toolSummary(it.sum ?? it.text);
	const headParts = [kind, sum];
	const evidenceId = extractEvidenceId(it.text);
	if (evidenceId) {
		const badge = document.createElement("span");
		badge.className = "tool-evidence";
		badge.textContent = `evidence ${evidenceId}`;
		badge.title = "REA Evidence id — cite it and page with inspect_analysis_view (parent_evidence_id)";
		headParts.push(badge);
	}
	// Subagent visibility: a finished delegate result names its child chat — open it by id (the
	// sidebar still hides subagents, D7). Clicking must not toggle the row open/closed.
	const openMsg = it.delegate ? openSubagentMessage(it.delegate.conversationId) : null;
	if (openMsg) {
		const openBtn = document.createElement("button");
		openBtn.type = "button";
		openBtn.className = "btn btn-sm btn-ghost tool-open-sub";
		openBtn.textContent = "Open subagent";
		openBtn.title = `Open the subagent's chat (chat ${it.delegate.conversationId}). Reopen this chat from the sidebar.`;
		openBtn.onclick = (e) => {
			e.preventDefault();
			e.stopPropagation();
			sendMsg(openMsg);
		};
		headParts.push(openBtn);
	}
	head.append(...headParts);
	const body = document.createElement("pre");
	body.className = "tool-pre";
	row.append(head, body);
	// The full text is only put in the page while the row is open, so long results cost nothing when closed.
	const paint = () => { body.textContent = row.open ? it.text : ""; };
	row.open = openTools.has(it.key);
	paint();
	row.addEventListener("toggle", () => {
		if (row.open) openTools.add(it.key);
		else openTools.delete(it.key);
		paint();
	});
	return row;
}

// One collapsed run: a summary line over the steps, each step keeping its full tool rows below.
function renderRun(items) {
	const steps = pairSteps(items);
	const summary = summarizeRun(steps);
	const text = formatRunSummary(summary);
	if (!text) return null;
	const run = document.createElement("details");
	run.className = "run";
	const runKey = items[0].key;
	run.open = runOpen.has(runKey);
	run.addEventListener("toggle", () => {
		if (run.open) runOpen.add(runKey);
		else runOpen.delete(runKey);
	});
	const head = document.createElement("summary");
	head.className = "run-summary";
	const summaryText = document.createElement("span");
	summaryText.className = "run-text";
	summaryText.textContent = text + (summary.errors > 0 ? ` · ${summary.errors} failed` : "");
	head.appendChild(summaryText);
	const stepsEl = document.createElement("div");
	stepsEl.className = "run-steps";
	for (const step of steps) {
		const stepEl = document.createElement("div");
		stepEl.className = "step" + (step.ok ? "" : " step-error");
		const stepHead = document.createElement("div");
		stepHead.className = "step-head";
		const mark = document.createElement("span");
		mark.className = step.ok ? "step-mark ok" : "step-mark err";
		mark.textContent = step.ok ? "✓" : "✗";
		const label = document.createElement("span");
		label.className = "step-label";
		let labelText = [step.tool, step.call ? targetOf(step.call.args) : ""].filter(Boolean).join(" ");
		const diff = diffCounts(step.tool, step.call?.args);
		if (diff && (diff.added || diff.removed)) labelText += ` +${diff.added} −${diff.removed}`;
		label.textContent = labelText;
		stepHead.append(mark, label);
		stepEl.appendChild(stepHead);
		if (!step.ok && step.result) {
			const tail = tailLines(step.result.text, 5);
			if (tail) {
				const tailEl = document.createElement("pre");
				tailEl.className = "step-tail";
				tailEl.textContent = tail;
				stepEl.appendChild(tailEl);
			}
		}
		if (step.call) stepEl.appendChild(renderToolRow(step.call));
		if (step.result) stepEl.appendChild(renderToolRow(step.result));
		stepsEl.appendChild(stepEl);
	}
	run.append(head, stepsEl);
	return run;
}

function render(entries, conversationId) {
	const top = out.scrollTop;
	if (conversationId !== undefined && conversationId !== null && conversationId !== blockCacheConversationId) {
		blockCache.clear();
		blockCacheConversationId = conversationId;
	}
	const ordered = [];
	const usedKeys = new Set();
	let pending = [];
	const flushRun = () => {
		if (!pending.length) return;
		const flushing = pending;
		pending = [];
		const key = `run:${flushing[0].key}`;
		const run = blockCache.get(key, blockSignature(flushing), () => renderRun(flushing));
		if (run) {
			ordered.push(run);
			usedKeys.add(key);
		}
	};
	for (let entryIndex = 0; entryIndex < entries.length; entryIndex++) {
		const e = entries[entryIndex];
		const list = items(e);
		if (list.length === 0) continue;
		// First pass over the entry's items: buffer its tool items into the pending run and collect
		// the content items for its box, flushing a previous run at exactly the points the old
		// rebuild did (before an entry whose first content precedes its tools, otherwise after
		// buffering this entry's tools and before its box).
		const contentItems = [];
		let entryHasContent = false;
		let flushedAtEntryStart = false;
		let entryToolCount = 0;
		for (const it of list) {
			if (it.key) {
				pending.push(it);
				entryToolCount += 1;
				continue;
			}
			if (!entryHasContent && entryToolCount === 0) {
				flushRun();
				flushedAtEntryStart = true;
			}
			entryHasContent = true;
			contentItems.push(it);
		}
		if (!entryHasContent) continue;
		if (!flushedAtEntryStart) flushRun();
		const entryKey = `entry:${e.id ?? entryIndex}`;
		const showActions = Boolean((e.kind === "pi.user" || e.kind === "pi.assistant") && Array.isArray(e.model) && e.model.length);
		// Read aloud buttons are built for every assistant item; html.tts-on only shows or hides
		// them in CSS (app.css), so a cached box stays valid when that class toggles.
		const box = blockCache.get(entryKey, blockSignature({ kind: e.kind ?? null, actions: showActions, endsWithTool: Boolean(list.at(-1).key), contentItems }), () => {
			// One box per entry, so the branch button can sit under the whole entry and show on hover.
			const box = document.createElement("div");
			box.className = "entry" + (e.kind === "pi.user" ? " entry-user" : "") + (list.at(-1).key ? " entry-tools" : "");
			const copyButtons = [];
			const speakButtons = [];
			for (const it of contentItems) {
				if (it.cls === "pill") {
					if (it.pill.detail) {
						const pill = document.createElement("details");
						pill.className = `event-pill pill-${it.pill.tone}`;
						const head = document.createElement("summary");
						head.className = "pill-text";
						head.textContent = it.pill.text;
						const detail = document.createElement("pre");
						detail.className = "pill-detail";
						detail.textContent = it.pill.detail;
						pill.append(head, detail);
						box.appendChild(pill);
					} else {
						const pill = document.createElement("div");
						pill.className = `pill pill-${it.pill.tone}`;
						pill.textContent = it.pill.text;
						box.appendChild(pill);
					}
					continue;
				}
				const div = document.createElement("div");
				div.className = it.cls;
				if (it.cls === "assistant") {
					const role = document.createElement("div");
					role.className = "role";
					role.textContent = it.label;
					const body = document.createElement("div");
					body.className = "md";
					body.innerHTML = renderMarkdown(it.text);
					enhanceCode(body);
					div.append(role, body);
					if (it.speak) {
						copyButtons.push(copyButton(it.text));
						speakButtons.push(speakButton(it.text));
					}
				} else div.textContent = it.cls === "user" ? it.text : it.text ? `${it.label}: ${it.text}` : it.label;
				box.appendChild(div);
			}
			if ((e.kind === "pi.user" || e.kind === "pi.assistant") && Array.isArray(e.model) && e.model.length) {
				const actions = document.createElement("div");
				actions.className = "entry-actions";
				const b = document.createElement("button");
				b.className = "branch";
				b.textContent = "Branch from here";
				b.title = "Start a new chat with the history up to this message";
				b.onclick = async () => {
					if (await confirmAction({ title: "Branch from here?", body: "The new chat gets the history up to and including this message, and you switch to it. Files and folder stay shared.", confirmLabel: "Branch" })) sendMsg({ type: "chat.fork", entryId: e.id });
				};
				actions.append(...copyButtons, ...speakButtons, b);
				box.appendChild(actions);
			}
			return box;
		});
		ordered.push(box);
		usedKeys.add(entryKey);
	}
	flushRun();
	// Reconcile the transcript with the ordered blocks: drop stale children, then append each block
	// in display order (appending a reused node moves it), and prune cached blocks no longer shown.
	const orderedSet = new Set(ordered);
	for (const child of Array.from(out.children)) {
		if (!orderedSet.has(child)) child.remove();
	}
	for (const node of ordered) out.appendChild(node);
	blockCache.prune(usedKeys);
	// Rebuilding the transcript clears it, so a reader who scrolled up gets their old position back (no smooth animation).
	if (follow) out.scrollTop = out.scrollHeight;
	else out.scrollTo({ top, behavior: "instant" });
	lastTop = out.scrollTop;
}

// Folders the person has collapsed in the sidebar (kept in this browser only).
const collapsedKey = "pdw-collapsed-folders";
let collapsed = new Set(JSON.parse(localStorage.getItem(collapsedKey) ?? "[]"));
// Folders whose long chat list the person has expanded past the first few (also browser-only).
const expandedKey = "pdw-expanded-folders";
let expanded = new Set(JSON.parse(localStorage.getItem(expandedKey) ?? "[]"));
// Chats bar width: drag the border (or use arrow keys on it). Saved in this browser only.
const chatsEl = document.getElementById("chats");
const splitEl = document.getElementById("chatsplit");
function setChatWidth(px, save) {
	const w = clampChatWidth(px);
	chatsEl.style.width = `${w}px`;
	splitEl.setAttribute("aria-valuenow", String(w));
	if (save) {
		try { localStorage.setItem(CHAT_WIDTH_KEY, String(w)); } catch { /* storage may be blocked; width still applies */ }
	}
	return w;
}
setChatWidth(parseChatWidth(localStorage.getItem(CHAT_WIDTH_KEY)), false);
// Chats rail (Phase 5): collapse the chats bar to a 56px initials rail. The 56px width bypasses
// clampChatWidth (setChatWidth) and is written only as the inline style + splitter aria value, so the
// saved expanded width in localStorage (CHAT_WIDTH_KEY, "chatsWidth") is never overwritten by railing;
// expanding restores it with save=false. The rail choice itself persists under RAIL_KEY in this browser.
let railOn = false;
function applyRail(on, save) {
	railOn = on;
	document.body.classList.toggle("chats-rail", on);
	railBtn.setAttribute("aria-pressed", String(on));
	railBtn.setAttribute("aria-label", on ? "Expand chats bar" : "Collapse chats bar");
	railBtn.title = on ? "Expand chats bar" : "Collapse chats bar to a rail";
	if (on) {
		chatsEl.style.width = RAIL_WIDTH + "px";
		splitEl.setAttribute("aria-valuenow", String(RAIL_WIDTH));
	} else {
		setChatWidth(parseChatWidth(localStorage.getItem(CHAT_WIDTH_KEY)), false);
	}
	if (save !== false) {
		try { localStorage.setItem(RAIL_KEY, on ? "1" : "0"); } catch { /* storage may be blocked; the rail still applies this session */ }
	}
	renderChats();
}
railBtn.onclick = () => applyRail(!railOn);
railNew.onclick = () => applyRail(false);
splitEl.addEventListener("pointerdown", (e) => {
	if (railOn) return;
	if (phoneMq.matches) return;
	if (e.button !== 0) return;
	e.preventDefault();
	const startX = e.clientX;
	const startW = chatsEl.getBoundingClientRect().width;
	document.body.classList.add("resizing");
	splitEl.setPointerCapture(e.pointerId);
	const move = (ev) => setChatWidth(startW + (ev.clientX - startX), false);
	const up = () => {
		splitEl.removeEventListener("pointermove", move);
		splitEl.removeEventListener("pointerup", up);
		splitEl.removeEventListener("pointercancel", up);
		document.body.classList.remove("resizing");
		setChatWidth(chatsEl.getBoundingClientRect().width, true);
	};
	splitEl.addEventListener("pointermove", move);
	splitEl.addEventListener("pointerup", up);
	splitEl.addEventListener("pointercancel", up);
});
splitEl.addEventListener("keydown", (e) => {
	if (railOn) return;
	if (phoneMq.matches) return;
	if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
	e.preventDefault();
	const dir = e.key === "ArrowLeft" ? -1 : 1;
	setChatWidth(chatsEl.getBoundingClientRect().width + dir * CHAT_WIDTH_STEP, true);
});

let lastChats = [];
let lastGranted = [];
let lastPinned = [];
// Server-tracked working labels by chat id (SWI): rebuilt from every `chats` message and replaced by
// `chats-working` flips. Only rendering reads it; the browser never sets it from local guesses.
let workingById = {};
// QN1: per-chat pending questions/pushes from the server attention map (background chats included).
// Driven only by chats/chats-working messages; renders the blinking dot and fires notifications.
let attentionById = {};
// Card 4D: per-chat last-run failure notices from the server failed map (chats rows / chats-working).
// Driven only by server messages; renders the red failed dot (precedence below working, above unread).
let failedById = {};
// QN2: the chat that was open at the previous attention update. A question that parked while its
// chat was still open is skipped then (open-chat path), so on the first update after the user
// switches away it must count as newly appeared for notifications, or it would never fire.
let attentionOpenId = null;
// QN6: signature of background pending keys already reported as "notifications blocked"
// (permission denied). Prevents the status line repeating on every attention update.
let deniedNotifyStatusSig = "";
// QN7: same dedupe for the two remaining silent gates — Notification API unavailable on this
// origin, and a newly appeared background item suppressed by the session dedupe set.
let unsupportedNotifyStatusSig = "";
let dedupeNotifyStatusSig = "";
// UNREAD1 (browser-local): chats whose run finished while another chat was open get a solid dot
// next to their name until opened. Persisted in this browser only; the working map stays server-pure.
const unreadKey = "pdw-unread-chats";
let unreadById = {};
try {
	const savedUnread = JSON.parse(localStorage.getItem(unreadKey) ?? "{}");
	if (savedUnread && typeof savedUnread === "object" && !Array.isArray(savedUnread)) unreadById = savedUnread;
} catch { unreadById = {}; }
function saveUnread() { try { localStorage.setItem(unreadKey, JSON.stringify(unreadById)); } catch { /* storage may be blocked; the dot still shows this session */ } }
// Browser-tab indicator (TAB): the tab title and favicon reflect the global working/attention maps
// (attention > working > idle), with the open chat's latest view as a replace-not-add overlay so it
// is never counted twice. BASE_TITLE was captured once at load; the title is only written here.
let tabIconEl = null;
let tabIconHref = "";
function updateTabIndicator() {
	// The server sends a chat's initial view BEFORE its open message, so the stored overlay is
	// tagged with its conversation id and only applied while it is still the open chat; before
	// that, the global maps (derived from the same live doc) carry the tab state.
	const overlayForOpen = tabOpenConvId !== null && openId !== null && String(tabOpenConvId) === String(openId);
	const state = tabActivityState({
		workingById,
		attentionById,
		openId,
		openWorking: overlayForOpen ? tabOpenWorking : undefined,
		openEntry: overlayForOpen ? tabOpenEntry : undefined,
	});
	document.title = tabTitle(state, BASE_TITLE);
	if (!tabIconEl) {
		tabIconEl = document.querySelector('link[rel="icon"]');
		if (!tabIconEl) {
			tabIconEl = document.createElement("link");
			tabIconEl.rel = "icon";
			tabIconEl.type = "image/svg+xml";
			document.head.appendChild(tabIconEl);
		}
	}
	const href = iconHref(state.kind);
	if (href !== tabIconHref) {
		tabIconHref = href;
		tabIconEl.href = href;
	}
}
updateTabIndicator();
// Adopt a new working map: any chat that just stopped working and is not open becomes unread.
function noteWorkingMap(nextById) {
	const newlyUnread = unreadIdsFromWorkingFlip(workingById, nextById, openId);
	for (const id of newlyUnread) unreadById[id] = true;
	if (newlyUnread.length) saveUnread();
	workingById = nextById ?? {};
	updateTabIndicator();
}
// Adopt a new failed map (Card 4D): server-pure, like the working/attention maps.
function noteFailedMap(nextById) {
	failedById = nextById && typeof nextById === "object" && !Array.isArray(nextById) ? nextById : {};
}
// Adopt a new attention map: notify for newly pending items in background chats (QN1; the open chat
// is handled by notifyPending on its view stream), then let renderChats show the blinking dots.
function noteAttentionMap(next) {
	const prev = attentionById;
	const wasOpenId = attentionOpenId;
	attentionOpenId = openId;
	attentionById = next && typeof next === "object" && !Array.isArray(next) ? next : {};
	updateTabIndicator();
	const live = liveKeys(lastQuestions, lastPushes);
	for (const k of attentionLiveKeys(attentionById)) live.add(k);
	for (const k of [...notifiedKeys]) if (!live.has(k)) notifiedKeys.delete(k);
	if (!notifyBox.checked || !("Notification" in window) || Notification.permission !== "granted") {
		// QN7: no Notification API on this origin (non-secure context — a LAN-IP http origin is
		// not exempt the way localhost/127.0.0.1 are). The Allow bar cannot show either, so a
		// waiting background chat was completely silent. Report it, deduped like the QN6 denied case.
		if (!("Notification" in window)) {
			const unsupportedSig = backgroundPendingSignature(attentionById, openId);
			if (unsupportedSig && unsupportedSig !== unsupportedNotifyStatusSig) {
				unsupportedNotifyStatusSig = unsupportedSig;
				toast("Browser notifications are not available on this origin — a chat is waiting for you, but alerts cannot show. The Notification API needs a secure context (HTTPS, or localhost/127.0.0.1); open the app from one of those to get alerts.", "warn");
			}
			if (!unsupportedSig) unsupportedNotifyStatusSig = "";
			return;
		}
		unsupportedNotifyStatusSig = ""; // QN7: API present again, so a future gap reports afresh
		dedupeNotifyStatusSig = ""; // QN7: blocked gates supersede the dedupe-suppressed report
		// QN3: a background chat is waiting but notifications would be blocked — surface the
		// permission request (the Allow click is the user gesture browsers require).
		// QN6: permission "denied" cannot be re-prompted and maybeShowNotifyBar correctly hides
		// the Allow bar for it — but then nothing said anything at all. Report it in the status
		// line instead, deduped by the pending-keys signature so every attention update does
		// not repeat the same message.
		const deniedSig = "Notification" in window && Notification.permission === "denied" ? notifyDeniedPendingSignature(attentionById, openId) : "";
		if (deniedSig) {
			if (deniedSig !== deniedNotifyStatusSig) {
				deniedNotifyStatusSig = deniedSig;
				toast("Browser notifications are blocked for this site — a chat is waiting for you, but alerts cannot show. Allow notifications in your browser's site settings for this origin, then they will work here.", "warn");
			}
			return;
		}
		deniedNotifyStatusSig = "";
		const hasBackgroundPending = Object.entries(attentionById).some(([id, entry]) => String(id) !== String(openId) && ((entry?.questions?.length ?? 0) > 0 || (entry?.pushes?.length ?? 0) > 0));
		if (hasBackgroundPending) maybeShowNotifyBar();
		return;
	}
	deniedNotifyStatusSig = ""; // QN6: no longer blocked, so a future denial reports afresh
	unsupportedNotifyStatusSig = ""; // QN7: API present, so a future gap reports afresh
	// QN7: snapshot BEFORE firing — keys this pass fires are added to notifiedKeys below and
	// must not count as suppressed. A newly appeared background item already in the session
	// dedupe set (attempted earlier, possibly dropped by the OS with no onerror) is skipped
	// silently forever; say so once per signature instead (QN5 suspect 1).
	const suppressedSig = notifySuppressedByDedupeSignature({ attention: attentionById, prev, wasOpenId, openId, alreadyNotified: notifiedKeys });
	for (const [id, entry] of Object.entries(attentionById)) {
		if (String(id) === String(openId)) continue; // the open chat's card + notifyPending cover it
		const known = lastChats.find((c) => String(c.id) === id);
		fireNotifications(notificationsFor({
			prevQuestions: String(id) === String(wasOpenId) ? [] : prev?.[id]?.questions ?? [], prevPushes: String(id) === String(wasOpenId) ? [] : prev?.[id]?.pushes ?? [],
			currQuestions: entry?.questions ?? [], currPushes: entry?.pushes ?? [],
			alreadyNotified: notifiedKeys,
			permission: Notification.permission,
			enabled: notifyBox.checked,
			hidden: document.hidden,
			focused: document.hasFocus(),
			chatTitle: known?.title ?? "",
			isOpenChat: false,
		}), Number(id));
	}
	if (suppressedSig && suppressedSig !== dedupeNotifyStatusSig) {
		dedupeNotifyStatusSig = suppressedSig;
		toast("A chat is waiting for you, but its notification was already attempted this session, so no new alert was sent — open that chat to answer it. If no alert appeared earlier, your browser/OS may have suppressed it.", "warn");
	}
	if (!suppressedSig) dedupeNotifyStatusSig = "";
}
// Chats without a real folder sit in server folders named chat-<digits>; label those groups "Unfiled" in the sidebar (display only).
const folderLabel = (name) => /^chat-\d+$/.test(name) ? "Unfiled" : name;
function iconSvg(name) {
	const entry = ICONS[name];
	const svgNs = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(svgNs, "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("width", "1em");
	svg.setAttribute("height", "1em");
	svg.setAttribute("aria-hidden", "true");
	svg.setAttribute("focusable", "false");
	if (entry.filled) {
		svg.setAttribute("fill", "currentColor");
	} else {
		svg.setAttribute("fill", "none");
		svg.setAttribute("stroke", "currentColor");
		svg.setAttribute("stroke-width", "2");
		svg.setAttribute("stroke-linecap", "round");
		svg.setAttribute("stroke-linejoin", "round");
	}
	for (const d of entry.paths) {
		const path = document.createElementNS(svgNs, "path");
		path.setAttribute("d", d);
		svg.append(path);
	}
	for (const c of entry.circles) {
		const circle = document.createElementNS(svgNs, "circle");
		circle.setAttribute("cx", String(c.cx));
		circle.setAttribute("cy", String(c.cy));
		circle.setAttribute("r", String(c.r));
		svg.append(circle);
	}
	return svg;
}
function renderChats(chats, granted, pinned) {
	if (chats) lastChats = chats;
	if (granted) lastGranted = granted;
	if (pinned) lastPinned = pinned;
	chatList.textContent = "";
	const groups = orderFolderGroups(groupByFolder(lastChats, mainChatId), lastPinned);
	lastGroups = groups;
	// Rebuild the folder picker from the folders on show (Unfiled plus real folders plus the
	// new-folder sentinel), preserving the selection when it is still among the options.
	const pickerOptions = folderOptions(groups);
	const selectedFolder = newFolder.value;
	newFolder.textContent = "";
	for (const pickerOption of pickerOptions) {
		const el = document.createElement("option");
		el.value = pickerOption.value;
		el.textContent = pickerOption.label;
		newFolder.appendChild(el);
	}
	newFolder.value = pickerOptions.some((o) => o.value === selectedFolder) ? selectedFolder : "";
	// Rebuild the Settings per-folder nav from the same groups (its declarations are hoisted
	// above this function's first synchronous call, so this is safe on the init-time render).
	syncFolderNav();
	if (railOn && !phoneMq.matches) {
		// Rail (Phase 5): a flat list of initials buttons in group order — collapse, preview and any
		// search query are ignored here (the query stays in the hidden search box and applies again on expand).
		for (const group of groups) {
			for (const pair of group.chats) {
				const btn = document.createElement("button");
				btn.type = "button";
				btn.className = "rail-chat" + (pair[0].id === openId ? " active" : "");
				btn.textContent = chatInitials(pair[0].title);
				btn.title = pair[0].title;
				btn.setAttribute("aria-label", pair[0].title);
				btn.onclick = () => { closeChatsDrawer(false); sendMsg({ type: "chat.open", conversationId: pair[0].id }); };
				// Same marker precedence as a normal row: attention, then working, then failed, then unread.
				const att = attentionLabelFor(attentionById, pair[0].id);
				if (att) {
					const dot = document.createElement("span");
					dot.className = "chat-attention-dot";
					dot.title = att;
					dot.setAttribute("aria-hidden", "true");
					btn.setAttribute("aria-label", pair[0].title + ", " + att);
					btn.appendChild(dot);
				} else if (workingLabelFor(workingById, pair[0].id)) {
					const wl = workingLabelFor(workingById, pair[0].id);
					const dot = document.createElement("span");
					dot.className = "chat-working-dot";
					dot.title = wl;
					dot.setAttribute("aria-hidden", "true");
					btn.setAttribute("aria-label", pair[0].title + ", " + wl);
					btn.appendChild(dot);
				} else if (failedLabelFor(failedById, pair[0].id)) {
					const dot = document.createElement("span");
					dot.className = "chat-failed-dot";
					dot.title = "Last run failed \u2014 open this chat for details";
					dot.setAttribute("aria-hidden", "true");
					btn.setAttribute("aria-label", pair[0].title + ", " + "Last run failed \u2014 open this chat for details");
					btn.appendChild(dot);
				} else if (unreadById[String(pair[0].id)] && pair[0].id !== openId) {
					const dot = document.createElement("span");
					dot.className = "chat-unread-dot";
					dot.title = "Unread";
					dot.setAttribute("aria-hidden", "true");
					btn.setAttribute("aria-label", pair[0].title + ", Unread");
					btn.appendChild(dot);
				}
				chatList.appendChild(btn);
			}
		}
		updateFocusDot();
		return;
	}
	const query = chatSearch.value.trim();
	const searching = query !== "";
	const displayGroups = searching ? filterSidebarGroups(groups, query) : groups;
	const sections = sidebarSections(displayGroups, lastPinned);
	if (searching && sections.length === 0) {
		const none = document.createElement("div");
		none.className = "muted";
		none.textContent = "No chats match";
		chatList.appendChild(none);
	}
	for (const section of sections) {
		const sectionHead = document.createElement("div");
		sectionHead.className = "section-head overline";
		sectionHead.textContent = `${section.label} · ${section.count}`;
		chatList.appendChild(sectionHead);
		for (const group of section.groups) {
			const hasFolder = group.folder !== "";
			const isCollapsed = hasFolder && !searching && collapsed.has(group.folder);
			// Which rows this group will actually render.
			const groupVisible = isCollapsed ? { pairs: [], hidden: group.chats.length } : visibleChatPairs(group.chats, openId, searching || expanded.has(group.folder));
			// Folder header gets ONE aggregated indicator next to the folder name (FSPIN1), but only
			// when the folder is collapsed: a spinning ring while any chat in the folder is working,
			// a blinking dot when any chat waits for the user's input (attention wins, open chat
			// included) — expanded folders already show each chat's own row marker.
			const workingChats = folderWorkingChats(group.chats, workingById);
			const waitingChats = folderAttentionChats(group.chats, attentionById);
			const activityState = folderActivityState(group.chats, workingById, attentionById);
			if (hasFolder) {
				const row = document.createElement("div");
				row.className = "folder-row";
				const pinIndex = lastPinned.indexOf(group.folder);
				const isPinned = pinIndex >= 0;
				if (isPinned) row.classList.add("pinned");
				const h = document.createElement("button");
				h.type = "button";
				h.className = "folder";
				h.setAttribute("aria-expanded", String(!isCollapsed));
				const fname = document.createElement("span");
				fname.className = "chat-title";
				fname.textContent = (isCollapsed ? "▸ " : "▾ ") + folderLabel(group.folder);
				h.append(fname);
				if (isCollapsed && activityState === "attention") {
					const dot = document.createElement("span");
					dot.className = "folder-attention-dot";
					const label = "Waiting for your input: " + waitingChats.map((c) => (c.title || "Chat") + " \u2014 " + attentionLabelFor(attentionById, c.id)).join("; ");
					dot.title = label;
					dot.setAttribute("aria-hidden", "true");
					h.setAttribute("aria-label", folderLabel(group.folder) + ", " + label);
					h.append(dot);
				} else if (isCollapsed && activityState === "working") {
					const dot = document.createElement("span");
					dot.className = "folder-working-spinner";
					const label = workingChats.map((c) => (c.title || "Chat") + " \u2014 " + workingLabelFor(workingById, c.id)).join("; ");
					dot.title = label;
					dot.setAttribute("aria-hidden", "true");
					h.setAttribute("aria-label", folderLabel(group.folder) + ", " + label);
					h.append(dot);
				}
				if (lastGranted.includes(group.folder)) {
					const badge = document.createElement("span");
					badge.className = "grant-badge";
					badge.textContent = " GitHub";
					badge.title = "This folder can use the GitHub token (git push, GitHub read). Change it under Secrets.";
					h.append(badge);
				}
				h.title = "/workspace/" + group.folder + " · " + group.chats.length + " chat(s)";
				h.onclick = () => {
					if (collapsed.has(group.folder)) collapsed.delete(group.folder);
					else collapsed.add(group.folder);
					localStorage.setItem(collapsedKey, JSON.stringify([...collapsed]));
					renderChats();
				};
				const plus = document.createElement("button");
				plus.type = "button";
				plus.className = "folder-plus";
				const gear = document.createElement("button");
				gear.type = "button";
				gear.className = "folder-plus";
				gear.append(iconSvg("gear"));
				gear.title = "Settings for /workspace/" + group.folder;
				gear.setAttribute("aria-label", "Settings for " + group.folder);
				gear.onclick = () => openWorkspace(group.folder);
				plus.append(iconSvg("plus"));
				plus.title = "New chat in /workspace/" + group.folder;
				plus.setAttribute("aria-label", "New chat in " + group.folder);
				plus.onclick = () => { closeChatsDrawer(false); sendMsg({ type: "chat.new", folder: group.folder }); };
				// Pin: same place and look as the other row buttons. (Pin restored 2026-12-11 at the
				// user's request; the up/down arrows were removed again 2026-12-12 at the user's
				// request — dragging reorders the pinned list, and the server still accepts the
				// old move message for compatibility with already-open old pages.)
				const pin = document.createElement("button");
				pin.type = "button";
				pin.className = "folder-plus folder-pin" + (isPinned ? " on" : "");
				// Monochrome pushpin in currentColor, like the ⚙ and + glyphs (the colour pin emoji rendered off-style).
				pin.append(iconSvg("pin"));
				pin.title = isPinned ? "Unpin " + group.folder + " from the top" : "Pin " + group.folder + " to the top";
				pin.setAttribute("aria-label", pin.title);
				pin.setAttribute("aria-pressed", String(isPinned));
				pin.onclick = () => sendMsg({ type: "folder.pin", folder: group.folder, pinned: !isPinned });
				// \u22ef menu (Card 4C): the pin/gear/+ buttons above are hover/focus-only; this menu repeats
				// their two actions and adds the rename/delete prompts from the Folders panel.
				const moreWrap = document.createElement("span");
				moreWrap.className = "folder-morewrap";
				const more = document.createElement("button");
				more.type = "button";
				more.className = "folder-plus folder-more";
				more.append(iconSvg("more"));
				more.title = "Folder actions for " + group.folder;
				more.setAttribute("aria-label", "Folder actions for " + group.folder);
				more.setAttribute("aria-haspopup", "menu");
				more.setAttribute("aria-expanded", "false");
				const folderMenu = document.createElement("div");
				folderMenu.className = "folder-menu";
				folderMenu.hidden = true;
				folderMenu.setAttribute("role", "menu");
				folderMenu.setAttribute("aria-label", "Folder actions");
				folderMenu.addEventListener("keydown", (e) => {
					if (e.key === "Tab") { closeOpenFolderMenu(false); return; }
					const items = [...folderMenu.querySelectorAll(".folder-menu-item")];
					if (!items.length) return;
					const current = items.indexOf(document.activeElement);
					let nextIndex = null;
					if (e.key === "ArrowDown") nextIndex = current < 0 ? 0 : (current + 1) % items.length;
					else if (e.key === "ArrowUp") nextIndex = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
					else if (e.key === "Home") nextIndex = 0;
					else if (e.key === "End") nextIndex = items.length - 1;
					else return;
					e.preventDefault();
					items[nextIndex].focus();
				});
				more.onclick = () => {
					const opening = folderMenu.hidden;
					if (opening) closeOpenFolderMenu(false);
					folderMenu.hidden = !opening;
					more.setAttribute("aria-expanded", String(opening));
					if (opening) folderMenu.querySelector(".folder-menu-item")?.focus();
				};
				const folderMenuItem = (label, onclick) => {
					const item = document.createElement("button");
					item.type = "button";
					item.className = "folder-menu-item";
					item.textContent = label;
					item.setAttribute("role", "menuitem");
					item.onclick = () => { closeOpenFolderMenu(false); onclick(); };
					folderMenu.appendChild(item);
					return item;
				};
				folderMenuItem("Folder settings", () => openWorkspace(group.folder));
				folderMenuItem("New chat", () => { closeChatsDrawer(false); sendMsg({ type: "chat.new", folder: group.folder }); });
				folderMenuItem("Rename folder\u2026", async () => {
					const typed = await confirmAction({ title: "Rename folder?", body: "The folder is renamed on disk; its chats and settings follow it.", confirmLabel: "Rename", inputLabel: "Folder name", initial: group.folder });
					if (typed === null) return;
					const newFolder = typed.trim();
					if (!newFolder || newFolder === group.folder) return;
					sendMsg({ type: "folder.rename", folder: group.folder, newFolder });
				});
				folderMenuItem("Delete folder\u2026", async () => {
					if (!(await confirmAction({ title: `Delete folder "${group.folder}"?`, body: "The folder and its files are deleted permanently. Its chats are hidden; their history is kept on the server.", confirmLabel: "Delete folder", danger: true, typeToConfirm: group.folder, inputLabel: `Type ${group.folder} to confirm` }))) return;
					sendMsg({ type: "folder.delete", folder: group.folder });
				});
				moreWrap.append(more, folderMenu);
				row.append(h, pin, gear, plus, moreWrap);
				// Drag the row itself to reorder folders. The drop computes the full visible folder order and sends it once.
				row.draggable = true;
				row.title = "/workspace/" + group.folder + " \u00b7 drag to reorder, or use the pin to keep it at the top";
				row.addEventListener("dragstart", (e) => {
					e.dataTransfer.setData("text/plain", group.folder);
					e.dataTransfer.effectAllowed = "move";
					row.classList.add("dragging");
				});
				row.addEventListener("dragend", () => {
					row.classList.remove("dragging");
					document.querySelectorAll(".folder-row.drop-target").forEach((r) => r.classList.remove("drop-target"));
				});
				row.addEventListener("dragover", (e) => {
					e.preventDefault();
					e.dataTransfer.dropEffect = "move";
					row.classList.add("drop-target");
				});
				row.addEventListener("dragleave", () => row.classList.remove("drop-target"));
				row.addEventListener("drop", (e) => {
					e.preventDefault();
					const dragged = e.dataTransfer.getData("text/plain");
					row.classList.remove("drop-target");
					if (!dragged || dragged === group.folder) return;
					const visible = groups.filter((g) => g.folder !== "").map((g) => g.folder).filter((f) => f !== dragged);
					visible.splice(groups.filter((g) => g.folder !== "").map((g) => g.folder).indexOf(group.folder), 0, dragged);
					// Keep pin membership coherent with the pin button: a drop saves the pinned folders (plus the
					// dragged one, pinned at its dropped rank) in their new order — not every folder, which would
					// silently pin all of them and wipe the curated subset. If every folder is already pinned
					// (an older full drag order), this is still the whole visible order.
					const order = visible.filter((f) => f === dragged || lastPinned.includes(f));
					sendMsg({ type: "folder.order", folders: order });
				});
				chatList.appendChild(row);
			}
			if (isCollapsed) continue;
			const { pairs: visible, hidden } = groupVisible;
			for (const [c, child] of visible) {
				const row = document.createElement("div");
				row.className = "chat-row";
				const b = document.createElement("button");
				b.className = "chat" + (child ? " child" : "") + (c.id === openId ? " active" : "") + (hasFolder ? " in-folder" : "") + (c.id === mainChatId ? " chat-main" : "");
				const name = document.createElement("span");
				name.className = "chat-title";
				name.textContent = (child ? "↳ " : "") + c.title;
				b.append(name);
				const att = attentionLabelFor(attentionById, c.id);
				if (att) {
					// A waiting chat blinks even when it is the open (focused) one: attention takes
					// precedence over the working spinner below it (user request 2026-12-10).
					const dot = document.createElement("span");
					dot.className = "chat-attention-dot";
					dot.title = att;
					dot.setAttribute("aria-hidden", "true");
					b.setAttribute("aria-label", c.title + ", " + att);
					b.append(dot);
				} else if (workingLabelFor(workingById, c.id)) {
					const wl = workingLabelFor(workingById, c.id);
					const dot = document.createElement("span");
					dot.className = "chat-working-dot";
					dot.title = wl;
					dot.setAttribute("aria-hidden", "true");
					b.setAttribute("aria-label", c.title + ", " + wl);
					b.append(dot);
				} else if (failedLabelFor(failedById, c.id)) {
					const dot = document.createElement("span");
					dot.className = "chat-failed-dot";
					dot.title = "Last run failed \u2014 open this chat for details";
					dot.setAttribute("aria-hidden", "true");
					b.setAttribute("aria-label", c.title + ", " + "Last run failed \u2014 open this chat for details");
					b.append(dot);
				} else if (unreadById[String(c.id)] && c.id !== openId) {
					const dot = document.createElement("span");
					dot.className = "chat-unread-dot";
					dot.title = "Unread";
					dot.setAttribute("aria-hidden", "true");
					b.setAttribute("aria-label", c.title + ", Unread");
					b.append(dot);
				}
				const relTime = formatRelativeTime(c.updatedAt, Date.now());
				if (relTime) {
					const time = document.createElement("span");
					time.className = "chat-time";
					time.textContent = relTime;
					const absTime = formatAbsoluteDate(c.updatedAt);
					if (absTime) time.title = absTime;
					b.append(time);
				}
				b.title = c.title;
				b.onclick = () => { closeChatsDrawer(false); sendMsg({ type: "chat.open", conversationId: c.id }); };
				row.appendChild(b);
				// The main chat has no delete button (the server refuses it too).
				if (c.id !== mainChatId) {
					const del = document.createElement("button");
					del.type = "button";
					del.className = "chat-del";
					del.append(iconSvg("close"));
					del.title = "Delete this chat (its history is kept on the server; it is only hidden)";
					del.setAttribute("aria-label", "Delete chat " + c.title);
					del.onclick = async (e) => {
						e.stopPropagation();
						if (!(await confirmAction({ title: "Delete this chat?", body: "It is hidden from the sidebar. Its history is kept on the server.", confirmLabel: "Delete", danger: true }))) return;
						sendMsg({ type: "chat.delete", conversationId: c.id });
					};
					row.appendChild(del);
				}
				chatList.appendChild(row);
			}
			// Long lists hide their excess behind a show-more / show-fewer button.
			const isExpanded = expanded.has(group.folder);
			if (!searching && (hidden > 0 || (isExpanded && group.chats.length > CHAT_PREVIEW_COUNT))) {
				const more = document.createElement("button");
				more.type = "button";
				more.className = "chat-more";
				more.textContent = hidden > 0 ? `Show ${hidden} more` : "Show fewer";
				more.setAttribute("aria-expanded", String(isExpanded));
				more.onclick = () => {
					if (expanded.has(group.folder)) expanded.delete(group.folder);
					else expanded.add(group.folder);
					localStorage.setItem(expandedKey, JSON.stringify([...expanded]));
					renderChats();
				};
				chatList.appendChild(more);
			}
		}
	}
	// Focus mode hides this sidebar, so its waiting count rides on the exit-focus button instead.
	updateFocusDot();
}

// Sidebar search (Phase 5): typing filters the list; Escape clears an active query (a second
// Escape, on the empty box, falls through to the global keydown handler) and Enter opens the
// first match exactly as a row click does, without clearing the search box.
chatSearch.addEventListener("input", () => renderChats());
chatSearch.addEventListener("keydown", (e) => {
	if (e.key === "Escape" && chatSearch.value !== "") {
		chatSearch.value = "";
		renderChats();
		e.preventDefault();
		e.stopPropagation();
		return;
	}
	if (e.key === "Enter") {
		const currentGroups = orderFolderGroups(groupByFolder(lastChats, mainChatId), lastPinned);
		const id = firstMatchId(filterSidebarGroups(currentGroups, chatSearch.value.trim()));
		if (id !== null) {
			e.preventDefault();
			closeChatsDrawer(false);
			sendMsg({ type: "chat.open", conversationId: id });
		}
	}
});

document.getElementById("workingtext").addEventListener("click", () => {
	const button = document.getElementById("workingtext");
	if (button.disabled) return;
	workingDetailOpen = !workingDetailOpen;
	renderWorkingDetail();
});

// Debug render metrics (Arch A): browser-local only (localStorage "pdw.debug", like
// "pdw.notify" below). When on, the About panel shows aggregate render() timings.
const debugMetricsBox = document.getElementById("debugmetrics");
const debugMetricsOut = document.getElementById("debugmetricsout");
let debugMetricsOn = false;
const renderMetrics = { count: 0, sum: 0, max: 0, lastEntries: 0 };
function updateDebugMetricsReadout() {
	if (!debugMetricsOut) return;
	debugMetricsOut.hidden = !debugMetricsOn;
	if (!debugMetricsOn) return;
	const avg = renderMetrics.count ? renderMetrics.sum / renderMetrics.count : 0;
	debugMetricsOut.textContent = "render avg " + avg.toFixed(1) + "ms max " + renderMetrics.max.toFixed(1) + "ms n=" + renderMetrics.count + " entries=" + renderMetrics.lastEntries;
}
if (debugMetricsBox) {
	debugMetricsOn = localStorage.getItem("pdw.debug") === "1";
	debugMetricsBox.checked = debugMetricsOn;
	debugMetricsBox.onchange = () => {
		debugMetricsOn = debugMetricsBox.checked;
		localStorage.setItem("pdw.debug", debugMetricsBox.checked ? "1" : "0");
		updateDebugMetricsReadout();
	};
}
updateDebugMetricsReadout();

function handleMessage(e) {
	const msg = JSON.parse(e.data);
	// Arch F PR3-2/PR3-5: a stamped reply settles its pending panel promise (see the
	// sendMsg comment for the removed registry); per-type routing below is unchanged.
	wsRequester.settle(msg);
	if (msg.type === "view") {
		if (msg.conversationId !== viewConvId) { viewConvId = msg.conversationId; resetWorkingTimer(); }
		const renderStartedAt = performance.now();
		render(msg.view.entries, msg.conversationId);
		const renderMs = performance.now() - renderStartedAt;
		renderMetrics.count += 1;
		renderMetrics.sum += renderMs;
		if (renderMs > renderMetrics.max) renderMetrics.max = renderMs;
		renderMetrics.lastEntries = msg.view.entries?.length ?? 0;
		if (debugMetricsOn) updateDebugMetricsReadout();
		showNotice(msg.notice, "failure", msg.conversationId);
		showWorking(msg.working);
		showWorkingDetail(msg.workingDetail, !!workingText(msg.working));
		showReview(msg.review);
		showKeepGoing(msg.keepGoing);
		showBillionContext(msg.billionContext);
		showDelegates(msg.delegates);
		showThinking(msg.thinking, msg.model);
		showChatModel(msg.model);
		showModelChip(msg.model, msg.thinking);
		showChatStats(msg.stats);
		showContextRing(msg.stats);
		renderUsage(msg.stats);
		// Footer Branch (Phase 4 D10): track the last entry the per-entry Branch button is offered on
		// (the same guard as in render() below) so the footer forks up to and including it.
		lastBranchEntryId = null;
		for (let i = (msg.view.entries?.length ?? 0) - 1; i >= 0; i--) {
			const e = msg.view.entries[i];
			if ((e.kind === "pi.user" || e.kind === "pi.assistant") && Array.isArray(e.model) && e.model.length) { lastBranchEntryId = e.id; break; }
		}
		branchBtn.disabled = lastBranchEntryId === null;
		maybeReadAloud(msg.view.entries);
		notifyPending(lastQuestions, lastPushes, msg.questions ?? [], msg.pushes ?? []);
		lastQuestions = msg.questions ?? [];
		renderQuestions(lastQuestions);
		lastPushes = msg.pushes ?? [];
		renderPushes(lastPushes);
		tabOpenConvId = msg.conversationId;
		tabOpenWorking = msg.working ?? null;
		tabOpenEntry = { questions: lastQuestions, pushes: lastPushes };
		updateTabIndicator();
		lastQueued = msg.queued ?? [];
		renderQueued(lastQueued);
		renderSubagents(msg.subagents ?? [], msg.delegateCounts);
		renderDock(lastQuestions, lastPushes, lastQueued, msg.subagents ?? []);
	} else if (msg.type === "result" && msg.kind) {
		// Arch F PR3-4: kind preserves the deleted answer-result/push-result/api-key-error
		// routing; delegate-cancel results still have no consumer branch (settled by
		// requestId at the head of handleMessage, exactly as before).
		if (msg.kind === "push" && !msg.ok) {
			decided.delete(msg.key);
			toast(msg.error, "error");
			renderPushes(lastPushes);
		} else if (msg.kind === "answer" && !msg.ok) {
			answered.delete(msg.key);
			toast(msg.error, "error");
			renderQuestions(lastQuestions);
		} else if (msg.kind === "api-key" && !msg.ok) formStatus(voiceMsg, msg.error, "error");
	} else if (msg.type === "review") {
		showReview(msg);
		formStatus(settingsMsg, msg.on ? "Review is on for this chat." : "Review is off for this chat.", "ok");
	} else if (msg.type === "billioncontext") {
		showBillionContext(msg.on);
		formStatus(settingsMsg, msg.on ? "Fold context is on for this chat." : "Fold context is off for this chat (compaction is on).", "ok");
	} else if (msg.type === "thinking") {
		showThinking(msg);
		formStatus(settingsMsg, msg.level ? `Thinking is ${msg.level} for this chat.` : `Thinking follows the default (${msg.global ?? "off"}) for this chat.`, "ok");
	} else if (msg.type === "chatmodel") {
		showChatModel(msg.model);
	} else if (msg.type === "keepgoing") {
		showKeepGoing(msg);
		formStatus(settingsMsg, msg.on ? "Keep going is on for this chat." : "Keep going is off for this chat.", "ok");
	} else if (msg.type === "open") {
		openId = msg.conversationId;
		updateTabIndicator(); // a stored view-before-open overlay now applies to this chat (TAB review fix)
		// Branch-entry/elapsed state intentionally NOT reset here: the server sends the initial view
		// before open, and the view handler resets both on conversation change (see resetWorkingTimer).
		refreshDeleteChatBtn();
		if (unreadById[String(openId)]) { delete unreadById[String(openId)]; saveUnread(); } // opening clears its unread dot (UNREAD1)
		if (!restorePending) saveLastChat(openId); // remember as the last open chat (see restorePending above)
		follow = true; // a newly opened chat starts at its newest message
		autoRead = { baseline: undefined };
		exitConversation(); // opening a (possibly different) chat ends any voice conversation
		// Opening a chat in a collapsed folder shows that folder, so the open chat is never hidden.
		if (msg.folder && collapsed.delete(msg.folder)) localStorage.setItem(collapsedKey, JSON.stringify([...collapsed]));
		titleEl.textContent = msg.title;
		if (msg.subagent && msg.subagent.parentId) {
			subagentParentId = msg.subagent.parentId;
			subagentBannerTextEl.textContent = `Subagent chat — ${msg.subagent.role}`;
			subagentBannerEl.hidden = false;
		} else {
			subagentParentId = null;
			subagentBannerEl.hidden = true;
		}
		instrText.value = msg.instructions ?? "";
		formStatus(instrMsg, "");
		openFolder = typeof msg.folder === "string" ? msg.folder : "";
		crumbEl.textContent = folderLabelText(openFolder) ?? "";
		crumbEl.title = openFolder ? `/workspace/${openFolder}` : "";
		folderNoteEl.textContent = !openFolder ? "" : /^chat-\d+$/.test(openFolder) ? `Unfiled — this chat has its own folder /workspace/${openFolder}.` : `Folder /workspace/${openFolder} — folder settings (model, pushes without asking) apply to every chat here.`;
		setStatus("ok");
		formStatus(newMsg, "");
		input.focus(); // a newly opened (or created) chat is ready to type in, no click needed
		sendMsg({ type: "chat.list" });
		sendMsg({ type: "schedule.list" });
	} else if (msg.type === "chats") {
		mainChatId = msg.mainId;
		refreshDeleteChatBtn();
		// QN6: store the chat list before handling attention, or a first-load notification
		// for a background chat finds no title yet and falls back to "Pi Durable".
		if (Array.isArray(msg.chats)) lastChats = msg.chats;
		noteWorkingMap(workingByIdFromChats(msg.chats));
		noteFailedMap(failedByIdFromChats(msg.chats));
		noteAttentionMap(msg.attention ?? {});
		renderChats(msg.chats, msg.granted, msg.pinned);
		// First chat list after a load: reopen the last open chat if it is still there.
		if (restorePending) {
			restorePending = false;
			const decision = lastChatDecision(pendingRestoreId, openId, msg.mainId, msg.chats);
			pendingRestoreId = null;
			if (decision.action === "open") sendMsg({ type: "chat.open", conversationId: decision.id });
			else if (decision.action === "save-open") saveLastChat(openId);
			else if (decision.action === "forget") forgetLastChat();
		}
	} else if (msg.type === "chats-working") {
		// A chat started or stopped working (tracked server-side from pi.live). Re-render the sidebar rows.
		noteWorkingMap(msg.working ?? {});
		noteFailedMap(msg.failed ?? {});
		noteAttentionMap(msg.attention ?? {});
		if (lastChats.length) renderChats();
	}
	else if (msg.type === "voice") {
		voiceOn(msg.ttsAvailable, msg.sttAvailable);
		if (audioSaving) {
			audioSaving = false;
			if (msg.ttsAvailable) { stopSpeech(); cachedSpeech = null; } // a saved voice address ends any in-flight sequence before the replay cache is dropped, so no later chunk is sent to the new server mid-reply or re-stored as a mixed-voice cache entry
			formStatus(audioUrlMsg, `Saved. Text-to-speech ${msg.ttsAvailable ? "on" : "off"}, speech-to-text ${msg.sttAvailable ? "on" : "off"}.`, "ok");
		}
	} else if (msg.type === "voice-text") {
		sttPending = false; // an STT response resolves the STT wait only; it never touches a TTS wait
		if (convoOn && convoPhase === "transcribing") {
			if (!msg.text || !msg.text.trim()) {
				setVoiceMsg("Didn't catch that — listening again. Click Conversation to stop.");
				convoPhase = "listening";
				refreshConvoBtn();
				startListening().then((started) => { if (!started && convoOn && convoPhase === "listening") exitConversation(); });
			} else {
				input.value = msg.text;
				growInput();
				convoPhase = "thinking";
				refreshConvoBtn();
				armConvoThinkingGrace(); // entering thinking arms the strand-recovery grace
				send("followUp");
			}
		} else {
			setVoiceMsg("");
			input.value = msg.text;
			growInput();
			input.focus();
		}
	} else if (msg.type === "voice-audio") {
		const retired = retiredTtsGen !== null && retiredTtsGen === ttsGen;
		const late = ttsLate && !ttsPending;
		if (retired) {
			// A retired outstanding chunk (retirePendingSpeech) answered late: a single-chunk sequence's
			// bytes are cached under pendingText exactly like the watchdog-late branch below, but consume
			// it quietly — never exit Conversation and never overwrite the phase message while Conversation
			// is on. A multi-chunk chunk is discarded instead: a partial sequence is never cached. This
			// runs before the TTS wait is finished, so it cannot clear a new turn's STT wait (sttPending).
			const lateText = pendingText;
			const retiredChunks = deadSpeechChunks;
			try {
				const bytes = Uint8Array.from(atob(msg.audio), (c) => c.charCodeAt(0));
				if (retiredChunks === 1 && lateText) cachedSpeech = { text: lateText, bytes: [bytes] };
				if (retiredChunks === 1 && lateText) cachedSpeechKey = speechCacheKey(lateText, pendingSpeechTag);
				if (!convoOn && retiredChunks === 1) setVoiceMsg("Audio is ready — click Read aloud again to play it.");
			} catch {
				if (!convoOn && retiredChunks === 1) setVoiceMsg("The speech server returned audio this browser could not play.");
			}
			consumeRetiredSpeech();
		} else {
			finishVoiceWait();
			if (late && pendingText) {
				const lateText = pendingText;
				const lateChunks = deadSpeechChunks;
				try {
					const bytes = Uint8Array.from(atob(msg.audio), (c) => c.charCodeAt(0));
					if (lateChunks === 1) {
						cachedSpeech = { text: lateText, bytes: [bytes] };
						cachedSpeechKey = speechCacheKey(lateText, pendingSpeechTag);
						setVoiceMsg("Audio is ready — click Read aloud again to play it.");
					}
				} catch {
					if (lateChunks === 1) setVoiceMsg("The speech server returned audio this browser could not play.");
				}
				pendingText = null;
				pendingSpeechTag = "";
				ttsLate = false;
				deadSpeechChunks = null;
				if (convoOn) exitConversation(); // late audio is handled above, never played, and ends a conversation
			} else {
				handleSpeechAudio(msg.audio);
			}
		}
	} else if ((msg.type === "result" || msg.type === "error") && retiredTtsGen !== null && retiredTtsGen === ttsGen) {
		// A retired outstanding request errored: consume it quietly BEFORE the sttPending branch —
		// no exit, no message overwrite, and never clear a new turn's STT wait.
		consumeRetiredSpeech();
	} else if ((msg.type === "result" || msg.type === "error") && sttPending) {
		sttPending = false;
		finishVoiceWait();
		invalidateSpeechSequence();
		deadSpeechChunks = null;
		pendingText = null;
		pendingSpeechTag = "";
		ttsLate = false;
		retiredTtsGen = null;
		setVoiceMsg(msg.type === "result" ? msg.error : msg.message);
		if (convoOn) exitConversation();
	} else if ((msg.type === "result" || msg.type === "error") && ttsPending) {
		finishVoiceWait();
		invalidateSpeechSequence();
		deadSpeechChunks = null;
		pendingText = null;
		pendingSpeechTag = "";
		ttsLate = false;
		setVoiceMsg(msg.type === "result" ? msg.error : msg.message);
		if (convoOn) exitConversation();
	} else if ((msg.type === "result" || msg.type === "error") && ttsLate && !ttsPending) {
		// The watchdog already told the user it took too long; a late error for that request is
		// consumed quietly instead of overwriting the timeout message or falling to the generic branch.
		ttsLate = false;
		pendingText = null;
		pendingSpeechTag = "";
		retiredTtsGen = null;
		deadSpeechChunks = null;
		if (convoOn) exitConversation();
	} else if ((msg.type === "result" || msg.type === "error") && audioSaving) {
		audioSaving = false;
		formStatus(audioUrlMsg, msg.type === "result" ? msg.error : msg.message, "error");
	} else if (msg.type === "result" || msg.type === "error") {
		// Arch F PR3-4: direct failures are result replies; fan-out errors still arrive as error.
		const errText = msg.type === "result" ? msg.error : msg.message;
		if (errText) toast(errText, "error");
		clearPendingFormStatuses();
		// Card 2D: a failed steer-now resubmit returns the withdrawn text as restoreText — put it back
		// in the composer above anything typed since, and focus it so the user can resend it at once.
		if (typeof msg.restoreText === "string" && msg.restoreText) {
			input.value = restoredComposerValue(input.value, msg.restoreText);
			growInput();
			input.focus();
		}
		// Unlock problems belong to the unlock bar only; other errors are shown by the toast above (a generic error carries no owning form).
		const unlockProblem = msg.reauth || /^(Enter the app token|That is not|Too many tries)/.test(errText ?? "");
		if (unlockProblem) {
			formStatus(unlockMsg, errText, "error");
			if (msg.reauth) {
				unlockBar.hidden = false;
				unlockChip.setAttribute("aria-expanded", "true");
				// The window closed (or was never open): show the lock, and say so where the user is looking.
				setUnlockLeft(0);
				if (!globalDlg.open) showNotice(errText + " Open Settings to unlock.", "transient");
			}
		}
	} else if (msg.type === "chat-instructions") {
		instrText.value = msg.instructions ?? "";
		formStatus(instrMsg, msg.instructions ? "Saved. Applies from the next request." : "Cleared for this chat.", "ok");
	} else if (msg.type === "schedules") {
		showSchedules(msg.schedules);
	} else if (msg.type === "folder-deleted") {
		if (msg.folder === wsFolder) { wsFolder = null; syncFolderNav(); }
		formStatus(newMsg, "Deleted folder " + msg.folder + ".", "ok");
		setStatus("ok");
	} else if (msg.type === "folder-renamed") {
		if (msg.folder === wsFolder) { wsFolder = msg.newFolder; syncFolderNav(); loadWorkspace(msg.newFolder); }
		if (msg.folder === openFolder) { openFolder = msg.newFolder; crumbEl.textContent = folderLabelText(openFolder) ?? ""; crumbEl.title = openFolder ? `/workspace/${openFolder}` : ""; folderNoteEl.textContent = !openFolder ? "" : /^chat-\d+$/.test(openFolder) ? `Unfiled — this chat has its own folder /workspace/${openFolder}.` : `Folder /workspace/${openFolder} — folder settings (model, pushes without asking) apply to every chat here.`; }
		if (collapsed.delete(msg.folder)) { collapsed.add(msg.newFolder); localStorage.setItem(collapsedKey, JSON.stringify([...collapsed])); }
		if (expanded.delete(msg.folder)) { expanded.add(msg.newFolder); localStorage.setItem(expandedKey, JSON.stringify([...expanded])); }
		formStatus(newMsg, `Renamed folder ${msg.folder} to ${msg.newFolder}.`, "ok");
		setStatus("ok");
	} else if (msg.type === "workspace") showWorkspace(msg);
	else if (msg.type === "workspace-agents") showWorkspaceAgents(msg);
	else if (msg.type === "settings") showSettings(msg);
	else if (msg.type === "auth") showKey(msg.anthropic, msg.providers);
	else if (msg.type === "build") checkBuild(msg.id);
	else if (msg.type === "mcp") showMcp(msg);
	else if (msg.type === "secrets") { showSecrets(msg); portalSend({ type: "portal.status" }); }
	else if (msg.type === "portal") showPortal(msg);
	else if (msg.type === "portal-scan") showPortalScan(msg);
	else if (msg.type === "portal-test") {
		portalTestOut.hidden = false;
		portalTestOut.textContent = `${msg.name}: ${msg.ok ? "ok" : "failed"}\n${msg.output || ""}`;
		formStatus(portalMsg, "");
	}
	else if (msg.type === "api-keys") {
		showApiKeys(msg.keys);
		formStatus(voiceMsg, "");
	} else if (msg.type === "api-key-created") {
		voiceKey.value = msg.key;
		voiceNew.hidden = false;
		voiceLabel.value = "";
		formStatus(voiceMsg, "Key created.", "ok");
	}
}

const input = document.getElementById("msg");
// The chat box is a textarea: Enter sends, Shift+Enter starts a new line. It grows with the text (capped by CSS max-height).
function growInput() {
	input.style.height = "auto";
	input.style.height = Math.min(input.scrollHeight, 160) + "px";
}
input.addEventListener("input", growInput);
input.onkeydown = (e) => {
	if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
		e.preventDefault();
		document.getElementById("f").requestSubmit();
	}
};
const send = (whenBusy) => {
	const text = input.value.trim();
	if (!text) return;
	sendMsg({ type: "chat.submit", content: text, whenBusy });
	input.value = "";
	growInput();
	follow = true; // sending is a clear sign the person wants to see the answer
};
document.getElementById("f").onsubmit = (e) => {
	e.preventDefault();
	send("followUp");
};
document.getElementById("steer").onclick = () => send("steer");

// Focus mode (single chat): hide the chats bar, splitter and header and widen the transcript
// column (CSS under body.focus-mode in index.html) — just transcript, composer and stats, like
// Pi in a fullscreen terminal. This browser only (public/focus-view.js), restored on load;
// toggled by the Focus button, Ctrl+. anywhere, or Esc when nothing that owns Esc has focus.
// Exiting returns focus to the composer.
const focusBtn = document.getElementById("focusbtn");
const focusExit = document.getElementById("focusexit");
const focusDot = document.getElementById("focusdot");
let focusMode = false;
function updateFocusDot() {
	const waiting = backgroundWaitingCount(attentionById, openId);
	if (focusDot) focusDot.hidden = waiting === 0;
	if (focusExit) focusExit.setAttribute("aria-label", waiting > 0 ? `Exit focus mode. ${waiting} background chat${waiting === 1 ? " is" : "s are"} waiting for your input.` : "Exit focus mode");
}
function applyFocusMode(on, save = true) {
	if (on) { closeChatPanel(false); closeChatsDrawer(false); }
	focusMode = on;
	document.body.classList.toggle("focus-mode", on);
	focusBtn.setAttribute("aria-pressed", String(on));
	focusExit.hidden = !on;
	updateFocusDot();
	if (save) {
		try { localStorage.setItem(FOCUS_KEY, on ? "1" : "0"); } catch { /* storage may be blocked; focus still applies this session */ }
	}
	if (!on) input.focus();
}
focusBtn.onclick = () => applyFocusMode(true);
focusExit.onclick = () => applyFocusMode(false);
document.addEventListener("keydown", (e) => {
	const dialogOpen = !!document.querySelector("dialog[open]");
	// An open chat panel owns Esc and Ctrl+. first: Esc closes it and returns focus to its button
	// without exiting focus mode, and Ctrl+. while it is open closes the panel only (a second
	// Ctrl+. then toggles focus mode). An open dialog (e.g. Folder settings opened from the panel)
	// keeps priority, as before, so neither key reaches the panel behind it.
	if (!dialogOpen && !panelEl.hidden && e.key === "Escape") {
		e.preventDefault();
		closeChatPanel(true);
		return;
	}
	if (!dialogOpen && document.body.classList.contains("chats-open") && e.key === "Escape") {
		e.preventDefault();
		closeChatsDrawer(true);
		return;
	}
	if (e.key === "." && e.ctrlKey && !e.altKey && !e.metaKey) {
		if (!dialogOpen) {
			e.preventDefault();
			if (!panelEl.hidden) closeChatPanel(true);
			else applyFocusMode(!focusMode);
		}
		return;
	}
	if (e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === "k") {
		if (!dialogOpen && !focusMode) {
			e.preventDefault();
			if (railOn) applyRail(false);
			if (phoneMq.matches) openChatsDrawer();
			chatSearch.focus();
			chatSearch.select();
		}
		return;
	}
	if (focusMode && escapeExitsFocus({ key: e.key, tagName: document.activeElement?.tagName, contentEditable: document.activeElement?.isContentEditable, dialogOpen })) applyFocusMode(false);
});
let savedFocusMode = false;
try { savedFocusMode = parseFocusMode(localStorage.getItem(FOCUS_KEY)); } catch { savedFocusMode = false; }
applyFocusMode(savedFocusMode, false);

// Voice (audio.cpp via the app server). Audio is not stored: a clip is sent and its text goes into the input box for
// checking, replies are spoken on request, or — with Conversation on — in a loop: listen, transcribe, send,
// speak the reply, then listen again until the toggle is pressed or a playback/TTS error ends it.
const convoBtn = document.getElementById("convo");
const audioMsg = document.getElementById("audiomsg");
const MIC_MAX_MS = 60000;
const CONVO_ADVANCE_DELAY_MS = 400; // echo tail: wait this long after playback ends before re-listening
const CONVO_THINKING_GRACE_MS = 3000; // thinking-strand recovery grace (re-armed while busy; no absolute thinking timeout)
let sttPending = false; // an STT wait (transcribing) — TTS waits use ttsPending below, never this flag
// Read-aloud watchdog: the server timeout is DEFAULT_TIMEOUT_MS (360s) in src/voice.ts, so this
// client wait must stay above it (SPEAK_TIMEOUT_MS must stay above DEFAULT_TIMEOUT_MS).
const SPEAK_TIMEOUT_MS = 390_000;
const SPEECH_CHUNK_CHARS = 1000; // one voice-tts per chunk, each well under the server 4000-char cap
const SPEECH_CACHE_MAX_CHUNKS = 20;
const SPEECH_CACHE_MAX_BYTES = 10 * 1024 * 1024;
let ttsTimer = null;
let ttsGen = 0;
let ttsPending = false;
let pendingText = null;
let pendingSpeechTag = ""; // emotion snapshot taken when pendingText was sent, so a late single chunk is cached under its own tag
let ttsLate = false; // the watchdog fired but audio (or an error) for pendingText may still arrive
let retiredTtsGen = null; // ttsGen snapshot of a retired outstanding voice-tts (see retirePendingSpeech), else null
let deferredAutoText = null; // an auto-read reply stashed while retired/pending speech is outstanding
// Chunked player state: at most one outstanding voice-tts at a time (WS responses carry no request id, so
// chunk attribution is by send order), one playSeq per sequence, and depth-1 prefetch (one chunk playing,
// one in flight or buffered ahead). speechSeqState is the active sequence or null; speechSeqGen bumps on
// every invalidation. deadSpeechChunks remembers an invalidated sequence's chunk count while its in-flight
// chunk may still arrive, so retired/late/discard handling can cache a single chunk yet never a partial multi.
let speechSeqGen = 0;
let speechSeqState = null;
let deadSpeechChunks = null;
let pendingBlockedPlay = null; // conversation chunk retained after a NotAllowedError block, replayed on the next gesture
let gestureResumeArmed = false; // the capture-phase gesture-resume listeners are registered exactly once
function finishVoiceWait(gen) {
	// TTS wait only: clears the watchdog timer and ttsPending. It must never touch sttPending, so a
	// retired/abandoned TTS response can never clear a new turn's STT wait.
	if (gen !== undefined && gen !== ttsGen) return;
	if (ttsTimer) clearTimeout(ttsTimer);
	ttsTimer = null;
	ttsPending = false;
}
function invalidateSpeechSequence() {
	// Bump the sequence generation and drop the active sequence and its buffered chunks, so no further
	// chunk is sent and no buffered chunk plays afterward. The chunk count is kept in deadSpeechChunks
	// for the retired/late/discard handling of a chunk that may still be in flight.
	speechSeqGen++;
	pendingBlockedPlay = null; // superseding/invalidating ends any gesture-resume retention for the old sequence
	if (!speechSeqState) return;
	// While a retired outstanding chunk is still awaited, its snapshot count must survive: an unrelated
	// invalidation (e.g. a cache replay) must not overwrite it, or a partial multi-chunk chunk could be
	// cached under the retired text (replay is then blocked by the bytes/chunks length guard, wasting the slot).
	if (retiredTtsGen === null) deadSpeechChunks = speechSeqState.chunks.length;
	speechSeqState.dead = true;
	speechSeqState.bytes = [];
	speechSeqState = null;
}
function isValidSpeechSequence(state) {
	return !!state && !state.dead && state === speechSeqState && state.gen === speechSeqGen;
}
function retirePendingSpeech() {
	// Retire the outstanding voice-tts (if any): clear the watchdog timer, mark it late and keep
	// pendingText so its eventual voice-audio/error can be consumed (and the audio cached) under
	// that text. The send generation is snapshotted so consumption is unambiguous. An already-late
	// (watchdog-fired) outstanding request is retired the same way, so its late arrival is consumed
	// quietly instead of ending a conversation the user has since re-entered. The chunk sequence is
	// invalidated first (even when nothing is outstanding), so a retired sequence never sends or plays more.
	invalidateSpeechSequence();
	if (!ttsPending && !(ttsLate && pendingText)) return;
	if (ttsTimer) clearTimeout(ttsTimer);
	ttsTimer = null;
	ttsPending = false;
	ttsLate = true;
	retiredTtsGen = ttsGen;
}
function consumeRetiredSpeech() {
	// Consume a retired outstanding response (late voice-audio or error): clear the retired/late
	// state and replay a deferred auto-read (deferredAutoText) when Conversation is still thinking.
	retiredTtsGen = null;
	ttsLate = false;
	pendingText = null;
	pendingSpeechTag = "";
	deadSpeechChunks = null;
	const deferred = deferredAutoText;
	deferredAutoText = null;
	if (deferred && convoOn && convoPhase === "thinking") {
		clearConvoThinkingGrace(); // leaving thinking: the grace recovery must not also fire for this reply
		pendingAutoText = null;
		convoPhase = "speak-waiting";
		refreshConvoBtn();
		const started = speakText(deferred, true);
		if (!started) exitConversation("Conversation stopped: the reply could not be read aloud.");
	}
}
let micStop = null;
let convoOn = false;
let convoPhase = "off"; // off | listening | transcribing | thinking | speak-waiting | speaking
let convoGen = 0; // bumped on every exit/barge-in: continuations captured with an older gen are dead
let convoStarting = false; // a getUserMedia call inside startListening is in flight
let discardNextClip = false; // the next rec.onstop belongs to a recording Conversation was exited during
let convoAdvanceTimer = null; // pending echo-tail delay before advanceConversation re-listens; cancelled on exit
let pendingAutoText = null; // thinking-phase reply text recorded for grace recovery when autoReadStep does not speak it
let convoThinkingGraceTimer = null; // thinking-strand grace timer (gen-guarded; re-armed while the agent stays busy)
let convoSettledSeq = -1; // playSeq generation already settled (advanced or exited) exactly once
let autoRead = { baseline: undefined };
let audioEl = null;
let audioUrl = null;
let playSeq = 0;
let cachedSpeech = null; // { text, bytes: Uint8Array[] } of a complete played sequence (one entry per chunk), kept for instant replay
let cachedSpeechKey = ""; // speechCacheKey(cachedSpeech.text, its emotion tag); a replay must match on both text and tag
let replyEl = null; // one element for all replies; unlocked by a click, then given each reply's src in playWav
let silentUrl = null;
// A 0.1 s silent 16 kHz mono WAV, so the unlock play() has a real source.
function silentWavUrl() {
	const n = 1600;
	const buf = new ArrayBuffer(44 + n * 2);
	const v = new DataView(buf);
	const put = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
	put(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); put(8, "WAVE"); put(12, "fmt ");
	v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
	v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
	put(36, "data"); v.setUint32(40, n * 2, true);
	return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}
function unlockAudio() {
	try {
		if (replyEl && !replyEl.paused) return; // never interrupt a reply that is playing
		if (!replyEl) replyEl = new Audio();
		if (!silentUrl) silentUrl = silentWavUrl();
		replyEl.muted = true;
		replyEl.src = silentUrl; // always the silent clip here, never a reply URL
		const p = replyEl.play();
		// Only touch the element while it still holds the silent clip: a reply may have replaced it meanwhile.
		const done = () => {
			if (replyEl.src !== silentUrl) return;
			replyEl.pause();
			replyEl.currentTime = 0;
			replyEl.muted = false;
		};
		if (p && typeof p.then === "function") p.then(done, done);
		else done();
	} catch {
		// Unlock is best effort; playWav reports a real autoplay block.
	}
}
// Gesture-resume for an autoplay-blocked conversation chunk: unlockAudio seeds the shared element
// from the Conversation click, but after a long think+generation the first play() can still reject
// NotAllowedError. That chunk is retained (pendingBlockedPlay) instead of settling/exiting; the next
// genuine gesture unlocks the element and replays the retained chunk through playSpeechChunk, whose
// onended continues the sequence normally. The listeners are capture-phase and passive (never
// preventDefault), registered exactly once here, and no-op unless a blocked chunk is waiting.
function resumeBlockedPlayOnGesture(e) {
	if (e?.target instanceof Element && e.target.closest("#convo")) return;
	if (!pendingBlockedPlay || !convoOn) return;
	if (replyEl && !replyEl.paused) return; // never interrupt audio that is already playing (unlockAudio guards the same way)
	const blocked = pendingBlockedPlay;
	const state = blocked.state;
	if (!isValidSpeechSequence(state) || state.gen !== blocked.seqGen || state.playGen !== blocked.playGen || blocked.cgen !== convoGen) {
		pendingBlockedPlay = null; // the blocked sequence was superseded/invalidated: a late gesture is a no-op
		return;
	}
	pendingBlockedPlay = null;
	state.gestureResumed = true; // one gesture-resume per sequence: a second block of the replayed chunk fails terminally
	unlockAudio();
	playSpeechChunk(state, blocked.index);
}
function armGestureResumeListeners() {
	if (gestureResumeArmed) return;
	gestureResumeArmed = true;
	for (const type of ["pointerdown", "keydown", "touchend"]) document.addEventListener(type, resumeBlockedPlayOnGesture, { capture: true, passive: true });
}
armGestureResumeListeners();
// Browser notifications opt-in (BN): the choice lives in this browser only (localStorage), and turning it
// on requests Notification permission from that click. Both the pref and permission are required to notify.
const notifyBox = document.getElementById("notify");
notifyBox.checked = localStorage.getItem("pdw.notify") === "1";
notifyBox.onchange = () => {
	localStorage.setItem("pdw.notify", notifyBox.checked ? "1" : "0");
	if (!notifyBox.checked) return;
	if (!("Notification" in window)) {
		notifyBox.checked = false;
		localStorage.setItem("pdw.notify", "0");
		toast("Browser notifications are not supported in this browser.", "warn");
		return;
	}
	if (Notification.permission === "default") {
		Notification.requestPermission().then((p) => {
			if (p !== "granted") toast("Browser notifications stay off until permission is granted.", "warn");
		});
	} else if (Notification.permission === "denied") {
		toast("Browser notifications are blocked in the browser's site settings.", "warn");
	}
};

// QN3: browsers only show the permission prompt from a user gesture, and the Settings toggle is
// easy to miss, so when a background chat is waiting but notifications are not actually
// granted+on, show an in-app bar whose Allow button makes the request. Granting also enables
// the pref and immediately alerts for the currently parked background items.
const notifyBar = document.getElementById("notifybar");
const notifyAllow = document.getElementById("notifyallow");
const notifyNotNow = document.getElementById("notifynotnow");
let notifyPromptDismissed = false;
function maybeShowNotifyBar() {
	if (!notifyBar) return;
	if (notifyPromptDismissed || !("Notification" in window) || !notifyPromptNeeded({ permission: Notification.permission, enabled: notifyBox.checked })) {
		notifyBar.hidden = true;
		return;
	}
	notifyBar.hidden = false;
}
function fireCurrentAttentionNotifications() {
	for (const [id, entry] of Object.entries(attentionById)) {
		if (String(id) === String(openId)) continue;
		const known = lastChats.find((c) => String(c.id) === id);
		fireNotifications(notificationsFor({
			prevQuestions: [], prevPushes: [],
			currQuestions: entry?.questions ?? [], currPushes: entry?.pushes ?? [],
			alreadyNotified: notifiedKeys, permission: "granted", enabled: true,
			hidden: document.hidden, focused: document.hasFocus(),
			chatTitle: known?.title ?? "", isOpenChat: false,
		}), Number(id));
	}
}
if (notifyAllow) notifyAllow.onclick = async () => {
	notifyPromptDismissed = true;
	if (notifyBar) notifyBar.hidden = true;
	if (!("Notification" in window)) return;
	let permission = Notification.permission;
	if (permission === "default") {
		try { permission = await Notification.requestPermission(); } catch { return; }
	}
	if (permission !== "granted") { toast(permission === "denied" ? "Browser notifications are blocked for this site — allow notifications in your browser's site settings for this origin, then try again." : "Browser notifications stay off until permission is granted.", "warn"); return; }
	notifyBox.checked = true;
	localStorage.setItem("pdw.notify", "1");
	toast("Browser notifications on — we'll alert you when a chat is waiting.", "ok");
	fireCurrentAttentionNotifications();
};
if (notifyNotNow) notifyNotNow.onclick = () => { notifyPromptDismissed = true; if (notifyBar) notifyBar.hidden = true; };

function voiceOn(ttsAvailable, sttAvailable) {
	document.documentElement.classList.toggle("voice-on", ttsAvailable === true || sttAvailable === true);
	document.documentElement.classList.toggle("tts-on", ttsAvailable === true);
	document.documentElement.classList.toggle("stt-on", sttAvailable === true);
	convoBtn.hidden = !(ttsAvailable === true && sttAvailable === true);
	if (!(ttsAvailable === true && sttAvailable === true)) exitConversation(convoOn ? "Conversation needs both voice servers." : undefined);
	if (!ttsAvailable) { stopSpeech(); cachedSpeech = null; } // TTS off ends speech and drops the replay cache
}
function setVoiceMsg(text) {
	audioMsg.textContent = text;
}
function bytesToBase64(bytes) {
	let s = "";
	for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(s);
}
function pauseSpeechElement() {
	// Low-level element pause only (no sequence invalidation): internal playback transitions use this
	// so starting the next chunk of a sequence cannot invalidate that same sequence. External stops
	// go through stopSpeech below.
	if (audioEl) audioEl.pause();
	if (audioUrl) URL.revokeObjectURL(audioUrl);
	audioUrl = null;
}
function stopSpeech() {
	invalidateSpeechSequence();
	pauseSpeechElement();
}
function playBytes(bytes, text, gen, options = {}) {
	if (gen === undefined) gen = ++playSeq;
	const cgen = convoGen; // a barge-in/exit after this playback starts supersedes its reporting below
	pauseSpeechElement();
	try {
		audioUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
	} catch {
		setVoiceMsg("The speech server returned audio this browser could not play.");
		if (options.onFailure) options.onFailure();
		else if (settleConversation()) exitConversation();
		return false;
	}
	if (!replyEl) replyEl = new Audio();
	audioEl = replyEl;
	audioEl.muted = false;
	audioEl.src = audioUrl;
	let reported = false;
	const report = (msg) => {
		if (reported || gen !== playSeq || cgen !== convoGen) return;
		reported = true;
		setVoiceMsg(msg);
		if (options.onFailure) options.onFailure();
		else if (settleConversation()) exitConversation();
	};
	audioEl.onended = () => { if (gen === playSeq && cgen === convoGen) { pauseSpeechElement(); if (options.onEnded) options.onEnded(); else advanceConversation(); } };
	audioEl.onerror = () => report("Playback failed. Click Read aloud to try again.");
	const p = audioEl.play();
	if (convoOn && convoPhase === "speak-waiting" && gen === playSeq && cgen === convoGen) { convoPhase = "speaking"; refreshConvoBtn(); }
	if (p) p.then(undefined, (e) => {
		if (e && e.name === "NotAllowedError") {
			// Conversation (auto) sequences get one gesture-resume: retain the blocked chunk and wait
			// for a tap instead of reporting/settling/exiting. Manual playback (onBlocked declines)
			// keeps today's exact blocked message and failure path below.
			const retained = !reported && gen === playSeq && cgen === convoGen && options.onBlocked ? options.onBlocked() : false;
			if (retained) { reported = true; return; }
			report("Playback was blocked. Click Read aloud on this reply to play it.");
		}
		else report(`Playback failed (${(e && e.name) || "error"}). Click Read aloud to try again.`);
	});
	return true;
}
function newSpeechSequenceState(text, chunks, bytes, auto, fromCache, emotion = "") {
	return {
		gen: ++speechSeqGen, playGen: null, text, chunks, bytes, auto: !!auto, fromCache: !!fromCache, gestureResumed: false,
		// Emotion tag snapshotted in speakText: every chunk is sent with this tag inside its text, and the
		// completed sequence is cached under speechCacheKey(text, emotion), never under another tag.
		emotion: typeof emotion === "string" ? emotion : "",
		dead: false, nextToSend: fromCache ? chunks.length : 0, inFlight: -1, nextToPlay: 0, playingIndex: -1, started: false,
	};
}
function storeCachedSpeech(state) {
	// Only a complete sequence is cached, and only within the chunk/byte caps; an over-cap sequence still plays.
	if (state.chunks.length > SPEECH_CACHE_MAX_CHUNKS) return;
	let total = 0;
	for (const bytes of state.bytes) {
		if (!bytes) return;
		total += bytes.byteLength;
		if (total > SPEECH_CACHE_MAX_BYTES) return;
	}
	cachedSpeech = { text: state.text, bytes: state.bytes.slice() };
	cachedSpeechKey = speechCacheKey(state.text, state.emotion);
}
function failSpeechSequence(state) {
	// Sequence failure (the caller has set today's message: playBytes has already reported it, and the
	// chunk decode catch sets the cannot-play message before calling here): drop buffered chunks, stop
	// playback, then settle+exit exactly as a single-chunk playback failure did. A chunk still in flight
	// keeps ttsPending/pendingText, so its late audio is consumed by the retired/discard branches (the
	// auto path retires it via exitConversation) and is never played or cached as a partial sequence.
	if (!isValidSpeechSequence(state)) return;
	pauseSpeechElement();
	invalidateSpeechSequence();
	if (settleConversation()) exitConversation();
}
function advanceSpeechPlayback(state, finishedIndex) {
	// Intermediate onended: play the next buffered chunk in this sequence, or wait for the in-flight
	// chunk (phase stays "speaking" for auto). Only the final chunk's onended settles/advances.
	if (!isValidSpeechSequence(state)) return;
	if (state.playingIndex !== finishedIndex) return;
	state.playingIndex = -1;
	if (finishedIndex === state.chunks.length - 1) {
		invalidateSpeechSequence();
		deadSpeechChunks = null;
		advanceConversation();
		return;
	}
	state.nextToPlay = finishedIndex + 1;
	if (state.bytes[state.nextToPlay]) playSpeechChunk(state, state.nextToPlay);
}
function retainBlockedPlay(state, index) {
	// Retain an autoplay-blocked conversation chunk for gesture-resume (see resumeBlockedPlayOnGesture):
	// the bytes stay in the sequence state (a buffered next chunk stays buffered) and the phase stays
	// "speaking" — no settle, no exit, no failure. Declines (returns false) for manual sequences, an
	// invalidated sequence, or a sequence that already consumed its one gesture-resume, so playBytes
	// falls through to today's blocked report and failSpeechSequence.
	if (!state.auto || state.gestureResumed || !isValidSpeechSequence(state)) return false;
	pendingBlockedPlay = { state, seqGen: state.gen, index, playGen: state.playGen, cgen: convoGen };
	setVoiceMsg("Playback blocked by the browser — tap anywhere to continue.");
	return true;
}
function playSpeechChunk(state, index) {
	if (!isValidSpeechSequence(state)) return;
	const bytes = state.bytes[index];
	if (!bytes) return;
	if (state.playGen === null) state.playGen = ++playSeq; // one playSeq is allocated per sequence, at its first playback
	state.started = true;
	state.playingIndex = index;
	state.nextToPlay = index + 1;
	const ok = playBytes(bytes, state.text, state.playGen, {
		onEnded: () => advanceSpeechPlayback(state, index),
		onFailure: () => failSpeechSequence(state),
		onBlocked: () => retainBlockedPlay(state, index),
	});
	if (!ok) return;
	if (index === state.chunks.length - 1) storeCachedSpeech(state);
	// Depth-1 prefetch: a chunk starting playback sends the next unsent chunk (one in flight ahead),
	// so a chunk that lands while an earlier one plays is buffered without sending further ahead.
	if (!state.fromCache && state.inFlight < 0 && state.nextToSend < state.chunks.length) {
		sendSpeechChunk(state, state.nextToSend);
	}
}
function sendSpeechChunk(state, index) {
	// Send one chunk and re-arm the per-chunk watchdog (today's 390s semantics on expiry). Attribution is
	// by send order: at most one voice-tts is outstanding, because WS responses carry no request id.
	if (!isValidSpeechSequence(state)) return false;
	if (ttsPending) return false;
	// Tag this chunk at send time: the tag rides inside the voice-tts text (the WS shape is unchanged) and
	// the speech server consumes it. Tagging in place records exactly what was sent; each index is sent
	// once, and applyEmotionTag never stacks a second prefix, so the stored chunk stays single-tagged.
	state.chunks[index] = applyEmotionTag(state.chunks[index], state.emotion);
	try {
		sendMsg({ type: "voice.tts", text: state.chunks[index] });
	} catch {
		ttsGen++;
		if (ttsTimer) clearTimeout(ttsTimer);
		ttsTimer = null;
		ttsPending = false;
		pendingText = null;
		pendingSpeechTag = "";
		ttsLate = false;
		retiredTtsGen = null;
		const started = state.started;
		if (started) pauseSpeechElement();
		invalidateSpeechSequence();
		deadSpeechChunks = null;
		setVoiceMsg("The speech request could not be sent. Click Read aloud to try again.");
		if (started) { if (settleConversation()) exitConversation(); }
		else settleConversation();
		return false;
	}
	ttsPending = true;
	pendingText = state.text;
	pendingSpeechTag = state.emotion || "";
	ttsLate = false;
	retiredTtsGen = null;
	state.inFlight = index;
	state.nextToSend = index + 1;
	if (!state.started) setVoiceMsg("Reading…");
	const gen = ++ttsGen;
	if (ttsTimer) clearTimeout(ttsTimer);
	ttsTimer = setTimeout(() => {
		if (gen !== ttsGen) return;
		ttsTimer = null;
		ttsPending = false;
		ttsLate = true;
		if (isValidSpeechSequence(state)) invalidateSpeechSequence(); // pendingText kept for the late chunk
		setVoiceMsg("Reading… took too long. Click Read aloud to try again.");
		if (convoOn) exitConversation();
	}, SPEAK_TIMEOUT_MS);
	return true;
}
function handleSpeechAudio(audio) {
	// A normal (not retired, not watchdog-late) voice-audio landing for the one outstanding chunk.
	const state = speechSeqState;
	const expected = state && isValidSpeechSequence(state) ? state.inFlight : -1;
	if (!state || expected < 0) {
		// Its sequence already died (playback failure, a superseding replay, a stop): discard it quietly,
		// caching only a single chunk exactly as the retired branch does — never play, never exit.
		const discardedChunks = deadSpeechChunks;
		const discardedText = pendingText;
		const discardedTag = pendingSpeechTag;
		pendingText = null;
		pendingSpeechTag = "";
		ttsLate = false;
		deadSpeechChunks = null;
		if (discardedChunks === 1 && discardedText) {
			try {
				const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
				cachedSpeech = { text: discardedText, bytes: [bytes] };
				cachedSpeechKey = speechCacheKey(discardedText, discardedTag);
				if (!convoOn) setVoiceMsg("Audio is ready — click Read aloud again to play it.");
			} catch {
				if (!convoOn) setVoiceMsg("The speech server returned audio this browser could not play.");
			}
		}
		return;
	}
	state.inFlight = -1;
	let bytes;
	try {
		bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
	} catch {
		if (state.playGen === null) state.playGen = ++playSeq;
		pendingText = null;
		pendingSpeechTag = "";
		ttsLate = false;
		setVoiceMsg("The speech server returned audio this browser could not play.");
		failSpeechSequence(state);
		return;
	}
	state.bytes[expected] = bytes;
	pendingText = expected === state.chunks.length - 1 ? null : state.text;
	if (expected === state.chunks.length - 1) pendingSpeechTag = "";
	setVoiceMsg("");
	if (state.playingIndex < 0 && state.nextToPlay === expected) playSpeechChunk(state, expected);
	// Otherwise the chunk is buffered ahead of the playing chunk; advanceSpeechPlayback starts it on onended.
}
function copyButton(text) {
	const b = document.createElement("button");
	b.type = "button";
	b.className = "copybtn";
	b.textContent = "Copy";
	b.title = "Copy this reply as markdown";
	b.onclick = async () => {
		try {
			await navigator.clipboard.writeText(text);
			b.textContent = "Copied";
		} catch {
			b.textContent = "Copy failed";
		}
		setTimeout(() => (b.textContent = "Copy"), 1500);
	};
	return b;
}
function speakButton(text) {
	const b = document.createElement("button");
	b.type = "button";
	b.className = "speakbtn";
	b.textContent = "Read aloud";
	b.title = "Reads this reply aloud with the local speech server.";
	b.onclick = () => {
		unlockAudio();
		speakText(text);
	};
	return b;
}
// The current TTS emotion tag from the settings payload (the same client-side state that carries ttsUrl/
// sttUrl), snapshotted at speakText start so a settings change mid-sequence cannot retag later chunks.
function snapshotTtsEmotion() {
	return typeof current?.ttsEmotion === "string" ? current.ttsEmotion : "";
}
function speakText(text, auto = false) {
	// One chunk player for manual and auto speech: the cleaned text is split at SPEECH_CHUNK_CHARS and
	// played as a sequence (a single chunk is the degenerate case and behaves exactly as before).
	const clean = cleanForSpeech(text);
	if (!clean) return false;
	const emotion = snapshotTtsEmotion();
	const chunks = splitSpeechChunks(clean, SPEECH_CHUNK_CHARS);
	if (cachedSpeech && cachedSpeech.text === clean && Array.isArray(cachedSpeech.bytes) && cachedSpeech.bytes.length === chunks.length) {
		if (cachedSpeechKey === speechCacheKey(clean, emotion)) {
			// Cache hit: replay the complete sequence through the same player, with zero sends.
			const cachedBytes = cachedSpeech.bytes.slice();
			invalidateSpeechSequence();
			const state = newSpeechSequenceState(clean, chunks, cachedBytes, auto, true, emotion);
			speechSeqState = state;
			playSpeechChunk(state, 0);
			return true;
		}
		// Same text cached under a different (or no) emotion tag: never replay it as this tag; fall
		// through and synthesize fresh below.
	}
	// At most one outstanding voice-tts at a time (one chunk of one sequence): this invariant is
	// load-bearing because WS responses carry no request id, so two outstanding requests would be
	// indistinguishable and chunk attribution by send order would break — the guards below refuse
	// to overwrite a pending or late/retired outstanding chunk.
	if (ttsPending) {
		if (!auto) setVoiceMsg("Still reading the previous reply…");
		return false;
	}
	if (ttsLate && pendingText) {
		if (!auto) setVoiceMsg("The previous reply is still finishing. Click Read aloud again in a moment.");
		return false;
	}
	if (!ws || ws.readyState !== WebSocket.OPEN) {
		setVoiceMsg("Not connected. Click Read aloud to try again.");
		return false;
	}
	invalidateSpeechSequence(); // supersede any previous playback sequence (its element keeps playing until chunk 0 lands)
	deadSpeechChunks = null;
	const state = newSpeechSequenceState(clean, chunks, new Array(chunks.length).fill(null), auto, false, emotion);
	speechSeqState = state;
	return sendSpeechChunk(state, 0);
}
// The newest reply is the last transcript item when it is assistant text (not a tool step).
function maybeReadAloud(entries) {
	const all = entries.flatMap((e) => items(e));
	const last = all[all.length - 1];
	const text = last && last.cls === "assistant" ? last.text : null;
	const step = autoReadStep(autoRead, text);
	autoRead = step.state;
	// Thinking-strand recovery: record the reply text for the grace timer whenever Conversation is
	// thinking, REGARDLESS of step.speak. autoReadStep consumes the baseline before the phase gate
	// above it, so identical replies, the first reply in a chat (baseline reset on open) and
	// tool-ending replies (text null) would otherwise strand phase="thinking" forever. A null text
	// (the run ended in a tool item) clears any earlier recorded text: there is nothing to speak.
	if (text && convoOn && convoPhase === "thinking") pendingAutoText = text;
	else if (convoOn && convoPhase === "thinking") pendingAutoText = null;
	// Only a reply to a conversation turn (phase "thinking") is spoken: a reply to an earlier message
	// finishing while we are listening must never play over the live microphone.
	if (step.speak && convoOn && convoPhase === "thinking" && document.documentElement.classList.contains("tts-on")) {
		clearConvoThinkingGrace(); // leaving thinking for speak-waiting: the grace must not fire for this reply
		pendingAutoText = null; // the normal path speaks this text now (the speak-waiting transition is the guard against double-speak)
		convoPhase = "speak-waiting";
		refreshConvoBtn();
		const started = speakText(text, true);
		if (!started) {
			if ((ttsPending || retiredTtsGen !== null) && convoOn) {
				// The refusal is solely pending/retired speech: do not exit. Retire any still-pending
				// request first (a no-op when nothing is outstanding, idempotent when already retired)
				// so its eventual audio/error reaches consumeRetiredSpeech via the retired branches —
				// a merely pending request resolved below would play and never consume the stash.
				// Then stash this reply and stay in thinking for the replay there.
				retirePendingSpeech();
				deferredAutoText = text;
				convoPhase = "thinking";
				refreshConvoBtn();
			} else {
				exitConversation("Conversation stopped: the reply could not be read aloud.");
			}
		}
	}
}
// Browser clip (webm/ogg/mp4) -> 16 kHz mono WAV, the format the speech model takes.
async function clipToWavBase64(blob) {
	const ctx = new AudioContext();
	let decoded;
	try {
		decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
	} finally {
		await ctx.close();
	}
	const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
	const src = off.createBufferSource();
	src.buffer = decoded;
	src.connect(off.destination);
	src.start();
	const rendered = await off.startRendering();
	const wav = await encodeWav(rendered.getChannelData(0), 16000).arrayBuffer();
	return bytesToBase64(new Uint8Array(wav));
}
async function startListening() {
	clearConvoThinkingGrace(); // central clear point: listening supersedes any thinking-strand grace
	pendingAutoText = null; // a recorded thinking reply must never be spoken over a later turn
	const gen = convoGen;
	if (micStop || convoStarting) return false;
	if (sttPending) {
		setVoiceMsg("Still transcribing the previous recording…");
		return false;
	}
	if (!ws || ws.readyState !== WebSocket.OPEN) {
		setVoiceMsg("Not connected. Click Conversation to try again.");
		return false;
	}
	if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
		setVoiceMsg(!window.isSecureContext
			? `Recording needs HTTPS or localhost \u2014 this origin (${window.location.origin}) is not a secure context.`
			: "This browser cannot record audio.");
		return false;
	}
	// Barge-in at entry too: playing or still-being-read speech never refuses listening. Stop any
	// playback and retire the outstanding TTS (its late response is consumed quietly), then listen.
	if ((replyEl && !replyEl.paused) || ttsPending || ttsLate) {
		stopSpeech();
		retirePendingSpeech();
	}
	convoStarting = true;
	let stream;
	try {
		try {
			stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
		} catch (e) {
			if (!e || e.name !== "OverconstrainedError") throw e;
			stream = await navigator.mediaDevices.getUserMedia({ audio: true });
		}
	} catch {
		convoStarting = false;
		setVoiceMsg("Microphone access was refused.");
		if (convoOn) exitConversation();
		return false;
	}
	convoStarting = false;
	if (gen !== convoGen) {
		for (const t of stream.getTracks()) t.stop();
		return false;
	}
	convoOn = true;
	convoPhase = "listening";
	// discardNextClip is deliberately not cleared here: a still-pending onstop from an exited
	// recording must be the one to consume it (see rec.onstop).
	const chunks = [];
	const mimeCandidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
	const mimeType = typeof MediaRecorder.isTypeSupported === "function" ? mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) : undefined;
	const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
	const timer = setTimeout(() => micStop?.(), MIC_MAX_MS);
	convoBtn.classList.add("recording");
	// Hands-free VAD polls the live stream after rec.start(): RMS from an AnalyserNode feeds vadStep, and an
	// endpoint stops through this recording's micStop directly (the send path), so micStop self-nulling is
	// the single exit and a turn can never send twice. VAD cleanup is exactly-once (vadStopped) from both
	// micStop and rec.onstop; ticks from a stale generation/recorder are no-ops.
	let vadState = { speechMs: 0, silenceMs: 0, armed: false };
	let vadCtx = null;
	let vadSource = null;
	let vadAnalyser = null;
	let vadTimer = null;
	let vadStopped = false;
	const stopVad = () => {
		if (vadStopped) return;
		vadStopped = true;
		if (vadTimer !== null) clearInterval(vadTimer);
		vadTimer = null;
		try { vadSource?.disconnect(); } catch { /* best-effort VAD teardown */ }
		try { vadAnalyser?.disconnect(); } catch { /* best-effort VAD teardown */ }
		vadSource = null;
		vadAnalyser = null;
		const ctxToClose = vadCtx;
		vadCtx = null;
		if (ctxToClose) {
			const closing = ctxToClose.close();
			if (closing && typeof closing.catch === "function") closing.catch(() => { /* best-effort VAD teardown */ });
		}
	};
	const stopThisMic = () => {
		clearTimeout(timer);
		stopVad();
		if (micStop === stopThisMic) micStop = null;
		convoBtn.classList.remove("recording");
		refreshConvoBtn();
		if (rec.state !== "inactive") rec.stop();
	};
	micStop = stopThisMic;
	const startVad = () => {
		try {
			vadCtx = new AudioContext();
			vadCtx.resume()?.catch(() => { /* best-effort VAD resume */ });
			vadSource = vadCtx.createMediaStreamSource(stream);
			vadAnalyser = vadCtx.createAnalyser();
			vadAnalyser.fftSize = 1024;
			if (typeof vadAnalyser.getFloatTimeDomainData !== "function") throw new Error("getFloatTimeDomainData unavailable");
			vadSource.connect(vadAnalyser);
		} catch {
			stopVad(); // VAD is best-effort: manual Stop and the 60s cap still end the recording
			return;
		}
		const samples = new Float32Array(vadAnalyser.fftSize);
		vadTimer = setInterval(() => {
			if (vadStopped || gen !== convoGen || micStop !== stopThisMic || rec.state === "inactive") return;
			if (!vadCtx || vadCtx.state !== "running") return; // a suspended context reports silence: never count it toward an endpoint
			vadAnalyser.getFloatTimeDomainData(samples);
			let sum = 0;
			for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
			const rms = Math.sqrt(sum / samples.length);
			const step = vadStep(vadState, rms, VAD_POLL_MS);
			vadState = step.state;
			if (step.endpoint) micStop();
		}, VAD_POLL_MS);
	};
	rec.ondataavailable = (e) => chunks.push(e.data);
	rec.onstop = async () => {
		stopVad();
		for (const t of stream.getTracks()) t.stop();
		if (discardNextClip) { discardNextClip = false; return; }
		const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
		if (blob.size === 0) {
			setVoiceMsg("Nothing was recorded.");
			if (convoOn) {
				convoPhase = "listening";
				refreshConvoBtn();
				startListening().then((started) => { if (!started && convoOn) exitConversation(); });
			}
			return;
		}
		sttPending = true;
		if (convoOn) convoPhase = "transcribing";
		refreshConvoBtn();
		setVoiceMsg("Transcribing…");
		try {
			let audio;
			try {
				audio = await clipToWavBase64(blob);
			} catch {
				audio = await clipToWavBase64(blob); // retry once with a fresh AudioContext (clipToWavBase64 creates one per call)
			}
			if (gen !== convoGen) { sttPending = false; return; }
			sendMsg({ type: "voice.stt", audio, mime: "audio/wav" });
		} catch {
			sttPending = false;
			setVoiceMsg("This recording could not be decoded in this browser.");
			if (convoOn) exitConversation();
		}
	};
	rec.start();
	startVad();
	refreshConvoBtn();
	setVoiceMsg("Listening… pause to send, or click Stop to end the conversation and discard this recording.");
	return true;
}
convoBtn.onclick = async () => {
	if (micStop) { exitConversation("Conversation stopped: the current recording was discarded."); return; }
	if (convoStarting) { convoGen++; return; } // a click during the permission prompt cancels the pending entry
	if (convoOn && convoPhase === "speaking") {
		convoGen++; // barge-in: invalidate the playback continuation, then listen again
		settleConversation();
		stopSpeech();
		convoPhase = "listening";
		refreshConvoBtn();
		const started = await startListening();
		if (!started && convoOn) exitConversation();
		return;
	}
	if (convoOn) { exitConversation(); return; }
	// Entry only: refuse while the model is working. Internal re-listens (advance/barge-in/empty
	// transcript) deliberately skip this — a queued follow-up can keep body.busy set at playback end,
	// and that must not terminate the conversation (the thinking-phase gate covers those paths).
	if (document.body.classList.contains("busy")) {
		setVoiceMsg("The assistant is still working — click Conversation again when it finishes.");
		return;
	}
	unlockAudio();
	const started = await startListening();
	if (!started) { convoOn = false; convoPhase = "off"; refreshConvoBtn(); }
};
function refreshConvoBtn() {
	convoBtn.setAttribute("aria-pressed", String(convoOn));
	if (!convoOn) {
		convoBtn.textContent = "Conversation";
		convoBtn.title = "Voice conversation: talk, and replies are spoken aloud. Needs both voice servers.";
	} else if (micStop) {
		convoBtn.textContent = "Stop";
		convoBtn.title = "Stop conversation";
	} else if (convoPhase === "speaking") {
		convoBtn.textContent = "Conversation";
		convoBtn.title = "Click to interrupt and talk";
	} else {
		convoBtn.textContent = "Conversation";
		convoBtn.title = "Click to end conversation";
	}
}
function exitConversation(msg) {
	const wasOn = convoOn;
	const phase = convoPhase;
	convoGen++;
	if (convoAdvanceTimer !== null) clearTimeout(convoAdvanceTimer);
	convoAdvanceTimer = null;
	clearConvoThinkingGrace();
	pendingAutoText = null;
	pendingBlockedPlay = null;
	convoOn = false;
	convoPhase = "off";
	deferredAutoText = null;
	invalidateSpeechSequence(); // an exit (toggle, chat switch, socket close, failure) ends the chunk sequence
	convoBtn.setAttribute("aria-pressed", "false");
	if (wasOn) retirePendingSpeech(); // speaking still being prepared is retired as late/cached, never played
	if (wasOn && micStop) {
		discardNextClip = true;
		micStop();
	}
	if (wasOn && phase === "speaking") stopSpeech();
	refreshConvoBtn();
	if (msg !== undefined) setVoiceMsg(msg);
}
function settleConversation() {
	if (convoSettledSeq === playSeq) return false;
	convoSettledSeq = playSeq;
	return true;
}
function clearConvoThinkingGrace() {
	if (convoThinkingGraceTimer !== null) clearTimeout(convoThinkingGraceTimer);
	convoThinkingGraceTimer = null;
}
function armConvoThinkingGrace() {
	// Arm the thinking-strand recovery grace, superseding any existing grace timer. Armed on entering
	// thinking and on the busy->idle edge. At fire time: leave quietly if Conversation ended or the
	// phase moved on; if the agent is still busy, re-arm another grace interval (long tool runs
	// legitimately stay busy — there is NO absolute thinking timeout, and partial text is never spoken
	// nor is listening reopened mid-run); if idle and a deferred retired-response replay owns the
	// reply, keep waiting for consumeRetiredSpeech; if idle with recorded text, speak it through the
	// normal speakText entry (pending/retired refusals take the existing deferredAutoText stash);
	// if idle with nothing to speak, re-listen via advanceConversation's delayed path.
	clearConvoThinkingGrace();
	if (!convoOn || convoPhase !== "thinking") return;
	const gen = convoGen;
	convoThinkingGraceTimer = setTimeout(() => {
		convoThinkingGraceTimer = null;
		if (gen !== convoGen) return;
		if (!convoOn || convoPhase !== "thinking") { pendingAutoText = null; return; }
		if (document.body.classList.contains("busy")) { armConvoThinkingGrace(); return; }
		if (deferredAutoText) { armConvoThinkingGrace(); return; }
		const pending = pendingAutoText;
		pendingAutoText = null;
		if (!pending) {
			setVoiceMsg("No spoken reply this time — listening again.");
			advanceConversation();
			return;
		}
		convoPhase = "speak-waiting";
		refreshConvoBtn();
		const started = speakText(pending, true);
		if (!started) {
			if ((ttsPending || retiredTtsGen !== null) && convoOn) {
				retirePendingSpeech();
				deferredAutoText = pending;
				convoPhase = "thinking";
				refreshConvoBtn();
			} else {
				exitConversation("Conversation stopped: the reply could not be read aloud.");
			}
		}
	}, CONVO_THINKING_GRACE_MS);
}
function advanceConversation() {
	// The thinking phase is admitted only for the grace timer's nothing-to-speak recovery: it has no
	// playback generation to settle (playSeq unchanged since the last turn already settled), so the
	// settle exactly-once guard below is skipped for that entry alone; speaking entries still settle.
	if (!convoOn || (convoPhase !== "speaking" && convoPhase !== "speak-waiting" && convoPhase !== "thinking")) return;
	if (convoPhase !== "thinking" && !settleConversation()) return;
	convoPhase = "listening";
	refreshConvoBtn();
	// Echo tail: delay the re-listen so the reply's tail in the room is not picked up as the next
	// turn. Gen-checked (an exit/barge-in supersedes it) and cancelled in exitConversation; a new
	// schedule supersedes any pending one. Barge-in does not come through here and stays immediate.
	const gen = convoGen;
	if (convoAdvanceTimer !== null) clearTimeout(convoAdvanceTimer);
	convoAdvanceTimer = setTimeout(() => {
		convoAdvanceTimer = null;
		if (gen !== convoGen || !convoOn) return;
		startListening().then((started) => { if (!started && convoOn) exitConversation(); });
	}, CONVO_ADVANCE_DELAY_MS);
}

// File uploads. The server saves each file under a safe name and returns its path in the workspace.
// A whole folder is limited by its total size, not its file count. Files are still sent one request each.
const MAX_FOLDER_BYTES = 2 * 1024 * 1024 * 1024;
let uploadCancelled = false;
function cancelUpload() {
	uploadCancelled = true;
}
for (const b of document.querySelectorAll(".uploadcancel")) b.onclick = cancelUpload;
function setUploadBusy(busy) {
	for (const b of document.querySelectorAll(".uploadcancel")) b.hidden = !busy;
}
// rel: the file's path inside a picked folder (sent as x-relative-path so the server creates the folders).
// stageId: when set, the file goes into the folder's staging area instead of its final place (see uploadFolder).
async function uploadFile(file, query, rel, stageId) {
	const headers = { "x-file-name": encodeURIComponent(file.name) };
	if (rel !== undefined) headers["x-relative-path"] = encodeURIComponent(rel);
	if (stageId !== undefined) headers["x-staging-id"] = stageId;
	const r = await fetch("/upload?" + query, { method: "POST", headers, body: file });
	return r.json().catch(() => ({ ok: false, error: "Upload failed." }));
}
async function postStage(route, query) {
	const r = await fetch("/upload/" + route + "?" + query, { method: "POST" });
	return r.json().catch(() => ({ ok: false, error: "Upload failed." }));
}
// Uploads a picked folder all or nothing. Files go into a staging folder in the workspace (.staging/<id>/).
// The folder is moved into place only after every file arrived (commit, which may add -2 to the name on a clash).
// If a file fails or the user cancels, the staging folder is removed, so nothing partial is left in the workspace.
// Returns saved, failed, top, folderPath (the final folder, when committed), cancelled, skipped, and error (if refused).
async function uploadFolder(files, query, onProgress) {
	const list = Array.from(files);
	const bytes = list.reduce((sum, f) => sum + f.size, 0);
	if (bytes > MAX_FOLDER_BYTES) return { saved: 0, failed: [], error: "The folder is " + (bytes / 1024 ** 3).toFixed(2) + " GB, over the 2 GB limit. Upload part of it." };
	const top = list.length ? list[0].webkitRelativePath.split("/")[0] : "";
	const failed = [];
	if (!list.length) return { saved: 0, failed, top, folderPath: "", cancelled: false, skipped: 0 };
	uploadCancelled = false;
	setUploadBusy(true);
	let i = 0;
	let folderPath = "";
	let error = "";
	try {
		const started = await postStage("start", query);
		if (!started.ok) return { saved: 0, failed, top, folderPath, cancelled: false, skipped: list.length, error: started.error || "Upload failed." };
		const id = started.id;
		for (; i < list.length; i++) {
			if (uploadCancelled) break;
			onProgress(i + 1, list.length);
			const f = list[i];
			const res = await uploadFile(f, query, f.webkitRelativePath || f.name, id);
			if (!res.ok) {
				failed.push(f.webkitRelativePath || f.name);
				error = res.error || "Upload failed.";
				break;
			}
		}
		if (i < list.length || failed.length) {
			await postStage("cancel", query + "&id=" + id);
		} else {
			onProgress(list.length, list.length);
			const done = await postStage("commit", query + "&id=" + id + "&top=" + encodeURIComponent(top));
			if (done.ok) folderPath = done.path;
			else {
				error = done.error || "Could not finish the folder upload.";
				await postStage("cancel", query + "&id=" + id);
			}
		}
	} finally {
		setUploadBusy(false);
	}
	const cancelled = uploadCancelled && i < list.length;
	const saved = folderPath ? list.length : 0;
	return { saved, failed, top, folderPath, cancelled, skipped: folderPath ? 0 : list.length, error: folderPath ? "" : error };
}
function folderSummary(res) {
	if (res.error) return res.error;
	const more = res.failed.length ? " Failed: " + res.failed.slice(0, 5).join(", ") + (res.failed.length > 5 ? " and more" : "") + "." : "";
	if (res.cancelled) return "Upload cancelled; nothing was saved from " + res.top + ".";
	return "Saved " + res.saved + " file(s) from " + res.top + " as " + res.folderPath + "." + more;
}
// One Attach button opens a small menu: Files uploads files, Folder uploads a whole folder (the two file inputs differ only in webkitdirectory).
const attachMenu = document.getElementById("attachmenu");
const closeAttachMenu = () => { attachMenu.hidden = true; document.getElementById("attach").setAttribute("aria-expanded", "false"); };
document.getElementById("attach").onclick = () => {
	attachMenu.hidden = !attachMenu.hidden;
	document.getElementById("attach").setAttribute("aria-expanded", String(!attachMenu.hidden));
};
document.addEventListener("click", (e) => { if (!attachMenu.hidden && !e.target.closest(".attachwrap")) closeAttachMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !attachMenu.hidden) { closeAttachMenu(); document.getElementById("attach").focus(); } });
document.getElementById("attachfiles").onclick = () => { closeAttachMenu(); document.getElementById("attachfile").click(); };
document.getElementById("attachfolder").onclick = () => { closeAttachMenu(); document.getElementById("attachdirpick").click(); };
document.getElementById("attachfile").onchange = async (e) => {
	const files = Array.from(e.target.files);
	e.target.value = "";
	if (!files.length) return;
	if (openId === null) return showNotice("Open a chat before uploading a file.");
	const paths = [];
	const failed = [];
	for (const file of files) {
		showNotice("Uploading " + file.name + "…");
		const res = await uploadFile(file, "chat=" + openId);
		if (res.ok) paths.push(res.path);
		else failed.push(file.name + ": " + res.error);
	}
	if (paths.length) { input.value = (input.value.trim() ? input.value.trimEnd() + " " : "") + paths.join(" "); growInput(); }
	showNotice(failed.length ? failed.join(" ") : "Uploaded " + paths.length + " file(s). Their paths are in your message.");
	input.focus();
};
document.getElementById("attachdirpick").onchange = async (e) => {
	const files = e.target.files;
	e.target.value = "";
	if (!files || !files.length) return;
	if (openId === null) return showNotice("Open a chat before uploading a folder.");
	const res = await uploadFolder(files, "chat=" + openId, (n, total) => showNotice("Uploading folder: " + n + " of " + total + "…"));
	if (res.error) return showNotice(res.error);
	if (res.saved && res.folderPath) { input.value = (input.value.trim() ? input.value.trimEnd() + " " : "") + res.folderPath; growInput(); }
	showNotice(folderSummary(res));
	input.focus();
};
const wsUploadMsg = document.getElementById("wsuploadmsg");
document.getElementById("wsupload").onchange = async (e) => {
	const files = Array.from(e.target.files);
	e.target.value = "";
	if (!files.length || !wsFolder) return;
	const saved = [];
	const failed = [];
	for (const file of files) {
		formStatus(wsUploadMsg, "Uploading " + file.name + "…", "info");
		const res = await uploadFile(file, "folder=" + encodeURIComponent(wsFolder));
		if (res.ok) saved.push(res.path);
		else failed.push(file.name + ": " + res.error);
	}
	formStatus(wsUploadMsg, failed.length ? failed.join(" ") : "Saved " + saved.length + " file(s).", failed.length ? "error" : "ok");
};
document.getElementById("wsuploaddir").onchange = async (e) => {
	const files = e.target.files;
	e.target.value = "";
	if (!files || !files.length || !wsFolder) return;
	const res = await uploadFolder(files, "folder=" + encodeURIComponent(wsFolder), (n, total) => {
		formStatus(wsUploadMsg, "Uploading folder: " + n + " of " + total + "…", "info");
	});
	formStatus(wsUploadMsg, res.error || folderSummary(res), res.error ? "error" : res.cancelled ? "warn" : "ok");
};
const newFolder = document.getElementById("newfolder");
const newMsg = document.getElementById("newmsg");
// Restore the rail preference on load (default expanded). This runs here rather than right after the
// initial setChatWidth call above because applyRail re-renders via renderChats, which reads newFolder
// (declared just above) and the focus-mode elements — all still in their temporal dead zone at the
// width code. lastChats is still empty here, so this first rail render is an empty list.
let savedRail = false;
try { savedRail = parseRail(localStorage.getItem(RAIL_KEY)); } catch { savedRail = false; }
applyRail(savedRail, false);
document.getElementById("new").onclick = async () => {
	let folder = newFolder.value;
	if (folder === NEW_FOLDER_OPTION) {
		const typed = await confirmAction({ title: "New folder?", body: "Create a folder and start the new chat in it.", confirmLabel: "Create folder", inputLabel: "Folder name for the new chat" });
		if (typed === null || !typed.trim()) { newFolder.value = ""; return; }
		folder = typed.trim();
	}
	formStatus(newMsg, folder ? "Creating folder…" : "", "info");
	closeChatsDrawer(false);
	sendMsg({ type: "chat.new", folder });
};
document.getElementById("logout").onclick = async () => {
	await fetch("/logout", { method: "POST" });
	location.href = "/login";
};
document.getElementById("stop").onclick = () => sendMsg({ type: "chat.abort" });
// Per-chat answer review: the checkbox turns it on, the dropdown picks the reviewer model ("" = the chat's model).
const reviewBox = document.getElementById("review");
const reviewerSelect = document.getElementById("reviewer");
const chatModelSelect = document.getElementById("chatmodel");
let lastChatModel = null;
// Models are grouped by provider (Anthropic / OpenAI / Meta Muse). Option values encode provider:modelId
// because the same model id could exist under two providers.
const PROVIDER_LABELS = { anthropic: "Anthropic", openai: "OpenAI", meta: "Meta (Muse)" };
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
// Fills a thinking select. emptyLabel gives the "inherit" option (per-chat / workspace selects); levels the
// selected model does not support are disabled, so an unsupported level can never be picked.
function fillThinkingSelect(select, levels, emptyLabel) {
	select.textContent = "";
	if (emptyLabel !== undefined) select.appendChild(new Option(emptyLabel, ""));
	for (const level of THINKING_LEVELS) {
		const o = new Option(level, level);
		if (levels && !levels.includes(level)) o.disabled = true;
		select.appendChild(o);
	}
}
function modelValue(m) { return `${m.provider ?? "anthropic"}:${m.id}`; }
function parseModelValue(v) {
	const i = (v ?? "").indexOf(":");
	return i < 0 ? { provider: "anthropic", modelId: v ?? "" } : { provider: v.slice(0, i), modelId: v.slice(i + 1) };
}
// The closed select only shows the model name, so name its provider beside it (reviewer options already carry a "Provider: " prefix).
function updateProviderCaption(select, spanId) {
	const span = document.getElementById(spanId);
	if (!span) return;
	const v = select.value;
	span.textContent = v ? (PROVIDER_LABELS[parseModelValue(v).provider] ?? parseModelValue(v).provider) : "";
}
function fillModelSelect(select, models, emptyLabel) {
	select.textContent = "";
	if (emptyLabel !== undefined) select.appendChild(new Option(emptyLabel, ""));
	const byProvider = new Map();
	for (const m of models) {
		const key = m.provider ?? "anthropic";
		if (!byProvider.has(key)) byProvider.set(key, []);
		byProvider.get(key).push(m);
	}
	for (const [provider, list] of byProvider) {
		const group = document.createElement("optgroup");
		group.label = PROVIDER_LABELS[provider] ?? provider;
		for (const m of list) group.appendChild(new Option(`${m.name} (${m.contextWindow.toLocaleString("en-US")} window)`, modelValue(m)));
		select.appendChild(group);
	}
}
reviewBox.onchange = () => void wsRequester.request({ type: "settings.review", on: reviewBox.checked }).catch(() => {});
reviewerSelect.onchange = () => {
	const { provider, modelId } = parseModelValue(reviewerSelect.value);
	void wsRequester.request({ type: "settings.review", reviewerModel: modelId, reviewerProvider: provider }).catch(() => {});
};

// Keep going: the loop continues an answer until it ends with DONE, up to the chosen cap. Per chat.
const keepBox = document.getElementById("keepgoing");
const keepMax = document.getElementById("keepmax");
keepBox.onchange = () => void wsRequester.request({ type: "settings.keep-going", on: keepBox.checked }).catch(() => {});
keepMax.onchange = () => void wsRequester.request({ type: "settings.keep-going", maxContinues: Number(keepMax.value) }).catch(() => {});
// Billion-context folding: per chat, on by default (server sends billionContext with each view).
const bcBox = document.getElementById("billioncontext");
bcBox.onchange = () => void wsRequester.request({ type: "settings.billion-context", on: bcBox.checked }).catch(() => {});
function showBillionContext(on) {
	bcBox.checked = on !== false;
}
// Delegates: per chat, on by default (server sends delegates with each view).
const delegatesBox = document.getElementById("delegates");
delegatesBox.onchange = () => void wsRequester.request({ type: "settings.delegates", on: delegatesBox.checked }).catch(() => {});
function showDelegates(on) {
	delegatesBox.checked = on !== false;
}
function showKeepGoing(k) {
	keepBox.checked = !!k?.on;
	keepMax.value = String(k?.maxContinues ?? 1);
}
// Internet is folder-level only, set in Settings, in the Folders section (Scope: folder vs whole workspace; Internet: folder-level, and the browser tool follows it). There is no per-chat internet override.
// Per-chat thinking: "" means inherit (workspace, then global). Options are limited to the chat model's levels.
const thinkingChat = document.getElementById("thinkingchat");
function showThinking(th, model) {
	if (!thinkingChat) return;
	const eff = model ?? lastChatModel ?? current?.settings;
	const info = current?.models?.find((x) => x.id === eff?.modelId && (x.provider ?? "anthropic") === (eff?.provider ?? "anthropic"));
	fillThinkingSelect(thinkingChat, info?.thinkingLevels, `Use default (${th?.global ?? "off"})`);
	thinkingChat.value = th?.level ?? "";
}
thinkingChat.onchange = () => void wsRequester.request({ type: "settings.thinking", level: thinkingChat.value || null }).catch(() => {});
function showChatModel(model) {
	if (!model) return;
	lastChatModel = model;
	if (!chatModelSelect?.options?.length) return;
	const def = model.default;
	const found = current?.models?.find((x) => x.id === def?.modelId && (x.provider ?? "anthropic") === (def?.provider ?? "anthropic"));
	const name = found?.id ?? def?.modelId ?? model.modelId;
	chatModelSelect.options[0].text = `Use default (${name})`;
	const isDefault = model.modelId === def?.modelId && (model.provider ?? "anthropic") === (def?.provider ?? "anthropic");
	chatModelSelect.value = isDefault ? "" : `${model.provider ?? "anthropic"}:${model.modelId}`;
}
chatModelSelect.onchange = () => {
	const { provider, modelId } = parseModelValue(chatModelSelect.value);
	void wsRequester.request({ type: "settings.chat-model", provider, modelId }).catch(() => {});
};
function showReview(r) {
	reviewBox.checked = !!r?.on;
	reviewerSelect.value = r?.reviewerModel ? `${r.reviewerProvider ?? "anthropic"}:${r.reviewerModel}` : "";
}
// Chat options popover replaced by the chat panel drawer: a click outside the panel closes it
// (the panel button toggles it separately, and its contains check here keeps that click from
// re-closing it). Escape is handled first in the focus-mode keydown handler above.
document.addEventListener("click", (e) => {
	if (!panelEl.hidden && !panelEl.contains(e.target) && !panelBtn.contains(e.target) && !modelChipEl.contains(e.target) && !ctxRingEl.contains(e.target) && !(e.target instanceof Element && e.target.closest("dialog"))) closeChatPanel(false);
	if (document.body.classList.contains("chats-open") && !chatsEl.contains(e.target) && e.target !== chatsBtn && !chatsBtn.contains(e.target) && !(e.target instanceof Element && e.target.closest("dialog"))) closeChatsDrawer(false);
});

// Settings bar: model and context limit, applied to every chat. The limit is in tokens; the server checks it.
const modelSelect = document.getElementById("model");
const limitInput = document.getElementById("limit");
const maxTurnsInput = document.getElementById("maxturns");
const maxSubagentsInput = document.getElementById("maxsubagents");
const settingsMsg = document.getElementById("settings-msg");

// Global settings dialog.
const globalDlg = document.getElementById("globaldlg");
function openSettings() {
	closeChatsDrawer(false);
	if (!globalDlg.open) {
		globalDlg.showModal();
		sendMsg({ type: "api-key.list" });
	}
	document.getElementById("globalclose")?.focus();
}
document.getElementById("globalbtn").onclick = () => openSettings();

// Unlock: one app-token check opens every gated area (<fieldset data-gated>) for 5 minutes. The server keeps its own
// window per connection and sends the time left (reauthLeftMs) with each secrets reply; the page only mirrors it.
const unlockBar = document.getElementById("unlockbar");
const unlockState = document.getElementById("unlockstate");
const unlockForm = document.getElementById("unlockform");
const unlockTokenInput = document.getElementById("unlocktoken");
const unlockMsg = document.getElementById("unlockmsg");
const unlockChip = document.getElementById("unlockchip");
let unlockUntil = 0; // page clock, ms; 0 means locked
let unlockWasOpen = false;
// Card 4B: the header chip toggles the expanded unlock form; applyUnlock below drives its text/countdown (existing timer).
unlockChip.onclick = () => {
	unlockBar.hidden = !unlockBar.hidden;
	unlockChip.setAttribute("aria-expanded", String(!unlockBar.hidden));
};
const isUnlocked = () => unlockUntil > Date.now();
function fmtLeft(ms) {
	const s = Math.max(0, Math.ceil(ms / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function setUnlockLeft(leftMs) {
	unlockUntil = leftMs > 0 ? Date.now() + leftMs : 0;
	applyUnlock();
}
function applyUnlock() {
	const open = isUnlocked();
	for (const fs of document.querySelectorAll("fieldset[data-gated]")) fs.disabled = !open;
	unlockBar.classList.toggle("open", open);
	unlockForm.hidden = open;
	unlockState.textContent = open ? `Unlocked. ${fmtLeft(unlockUntil - Date.now())} left.` : "Locked. Enter your app token to change keys, servers, hosts or secrets.";
	if (unlockChip) {
		unlockChip.textContent = open ? `Unlocked ${fmtLeft(unlockUntil - Date.now())}` : "Locked";
		unlockChip.classList.toggle("open", open);
	}
	// Row buttons outside the fieldsets depend on the unlock too: refresh them when it opens or closes.
	if (open !== unlockWasOpen && ws?.readyState === 1) {
		sendMsg({ type: "mcp.list" });
		sendMsg({ type: "portal.status" });
	}
	unlockWasOpen = open;
}
setInterval(() => {
	if (!unlockUntil) return;
	if (isUnlocked()) applyUnlock();
	else setUnlockLeft(0);
}, 1000);
unlockForm.onsubmit = (e) => {
	e.preventDefault();
	const token = unlockTokenInput.value;
	unlockTokenInput.value = "";
	formStatus(unlockMsg, "Checking…", "info");
	void wsRequester.request({ type: "secrets.reauth", token }).catch(() => {});
};

// Settings sections: one panel shown at a time, chosen from the left column.
// Scoped to buttons with a data-section: #logout also sits in the nav, and its own handler must not be overwritten here.
const settingsNav = document.querySelectorAll(".settings-nav button[data-section]");
const gatedSettingsSections = new Set(["voice", "ai", "git", "machines", "mcp", "secrets", "folders"]);
function showSettingsSection(name) {
	for (const b of settingsNav) b.classList.toggle("active", b.dataset.section === name);
	// Per-folder nav buttons (Card 4C, generated by syncFolderNav): the current folder's button
	// is the active one for the Folders section, instead of the generic Folders button.
	for (const b of document.querySelectorAll(".settings-nav button[data-folder]")) b.classList.toggle("active", name === "folders" && b.dataset.folder === wsFolder);
	if (name === "folders" && wsFolder) for (const b of settingsNav) if (b.dataset.section === "folders" && !b.dataset.folder) b.classList.remove("active");
	for (const p of document.querySelectorAll(".settings-panel")) p.hidden = p.dataset.panel !== name;
	unlockBar.hidden = !gatedSettingsSections.has(name);
	unlockChip.setAttribute("aria-expanded", String(!unlockBar.hidden));
}
for (const b of settingsNav) b.onclick = () => showSettingsSection(b.dataset.section);

// About lives in Settings as its own section (nav button data-section="about"); no separate dialog wiring needed.

// Home Assistant voice keys (in the global settings dialog). The plain key appears once, in voicenew.
const voiceKeys = document.getElementById("voicekeys");
const voiceForm = document.getElementById("voicekeyform");
const voiceLabel = document.getElementById("voicelabel");
const voiceMsg = document.getElementById("voicemsg");
const voiceNew = document.getElementById("voicenew");
const voiceKey = document.getElementById("voicekey");
function showApiKeys(keys) {
	voiceKeys.textContent = "";
	if (keys.length === 0) voiceKeys.innerHTML = '<li class="muted">No keys yet.</li>';
	for (const k of keys) {
		const li = document.createElement("li");
		const text = document.createElement("span");
		text.textContent = k.label + " · created " + new Date(k.createdAt).toLocaleString() + " ";
		const revoke = document.createElement("button");
		revoke.type = "button";
		revoke.className = "btn btn-sm btn-danger";
		revoke.textContent = "Revoke";
		revoke.onclick = async () => {
			if (!(await confirmAction({ title: "Revoke this key?", body: `${k.label} will stop working immediately.`, confirmLabel: "Revoke key", danger: true }))) return;
			void wsRequester.request({ type: "api-key.revoke", id: k.id }).catch(() => {});
		};
		li.append(text, revoke);
		voiceKeys.appendChild(li);
	}
}
voiceForm.onsubmit = (e) => {
	e.preventDefault();
	formStatus(voiceMsg, "Creating…", "info");
	void wsRequester.request({ type: "api-key.create", label: voiceLabel.value }).catch(() => {});
};
document.getElementById("voicecopy").onclick = () => {
	voiceKey.select();
	navigator.clipboard?.writeText(voiceKey.value).then(() => formStatus(voiceMsg, "Copied.", "ok"), () => formStatus(voiceMsg, "Select the key and copy it.", "warn"));
};
document.getElementById("voicehide").onclick = () => {
	voiceKey.value = "";
	voiceNew.hidden = true;
};
document.getElementById("globalclose").onclick = () => globalDlg.close();

// Folder (workspace) settings: the Folders panel inside Settings, one /workspace/<folder> at a
// time via the per-folder nav buttons (their state is declared near the top of this file; see there).
const wsTitle = document.getElementById("wstitle");
const wsModel = document.getElementById("wsmodel");
const wsThinking = document.getElementById("wsthinking");
wsModel.onchange = () => updateProviderCaption(wsModel, "wsmodelprovider");
const wsLimit = document.getElementById("wslimit");
const wsMaxTurns = document.getElementById("wsmaxturns");
const wsMcp = document.getElementById("wsmcp");
const wsCfgMsg = document.getElementById("wscfgmsg");
const wsVoice = document.getElementById("wsvoice");
const wsScope = document.getElementById("wsscope");
const wsInternet = document.getElementById("wsinternet");
const wsPushAllow = document.getElementById("wspushallow");
const wsCodemode = document.getElementById("wscodemode");
const wsAgents = document.getElementById("wsagents");
const wsAgentsMsg = document.getElementById("wsagentsmsg");
const wsAgentsCount = document.getElementById("wsagentscount");
function updateAgentsCount() {
	if (wsAgentsCount) wsAgentsCount.textContent = agentsCountText(wsAgents.value);
}
wsAgents.addEventListener("input", updateAgentsCount);
const wsDeleteMsg = document.getElementById("wsdeletemsg");
const wsDeleteHint = document.getElementById("wsdeletehint");
const wsRenameMsg = document.getElementById("wsrenamemsg");
const wsRenameHint = document.getElementById("wsrenamehint");
const wsNewName = document.getElementById("wsnewname");
let wsMcpNames = [];
// Card 4B: sticky dirty tracking for the folder forms. Snapshot = JSON of [field name, value, checked]
// for inputs/selects/textareas in #wscfgform/#wsagentsform, taken at fill time (showWorkspace /
// showWorkspaceAgents re-snapshot, which clears dirty). One delegated listener on #wsfolderbody
// recomputes dirty -> #wsfooter.dirty + #wsdiscard; Discard reloads from the server (no new message).
const wsFooter = document.getElementById("wsfooter");
const wsDiscard = document.getElementById("wsdiscard");
let wsFormSnapshot = null;
function wsFormValues() {
	return JSON.stringify([...document.querySelectorAll("#wscfgform input, #wscfgform select, #wscfgform textarea, #wsagentsform input, #wsagentsform select, #wsagentsform textarea")].map((el) => [el.name || el.id, el.value, el.checked]));
}
function updateWsDirty() {
	const dirty = wsFormSnapshot !== null && wsFormValues() !== wsFormSnapshot;
	wsFooter.classList.toggle("dirty", dirty);
	wsDiscard.hidden = !dirty;
}
function snapshotWsForms() {
	wsFormSnapshot = wsFormValues();
	updateWsDirty();
}
wsFolderBody.addEventListener("input", updateWsDirty);
wsFolderBody.addEventListener("change", updateWsDirty);
wsDiscard.onclick = () => { if (wsFolder) loadWorkspace(wsFolder); };
function loadWorkspace(folder) {
	wsFolder = folder;
	wsTitle.textContent = "Folder settings /workspace/" + folder;
	wsAgents.value = "";
	updateAgentsCount();
	formStatus(wsAgentsMsg, "Loading…", "info");
	formStatus(wsCfgMsg, "");
	if (wsRenameMsg) formStatus(wsRenameMsg, "");
	if (wsNewName) wsNewName.value = "";
	wsMcp.textContent = "Loading…";
	fillWsModels();
	wsFolderBody.hidden = false;
	wsFolderEmpty.hidden = true;
	void wsRequester.request({ type: "workspace.get", folder }).catch(() => {});
	void wsRequester.request({ type: "workspace.agents-get", folder }).catch(() => {});
}
function openWorkspace(folder) {
	openSettings();
	showSettingsSection("folders");
	syncFolderNav();
	if (settingsFolderOptions(lastGroups).includes(folder)) {
		wsFolder = folder;
		loadWorkspace(folder);
		syncFolderNav();
	} else {
		wsFolder = null;
		wsFolderBody.hidden = true;
		wsFolderEmpty.hidden = false;
		syncFolderNav();
	}
	document.querySelector(".settings-panels").scrollTop = 0;
	[...document.querySelectorAll(".settings-nav button[data-folder]")].find((b) => b.dataset.folder === folder)?.focus();
}
function fillWsModels() {
	fillModelSelect(wsModel, current?.models ?? [], "Use global");
}
function showWorkspace(msg) {
	if (msg.folder !== wsFolder) return;
	const cfg = msg.config ?? {};
	fillWsModels();
	wsModel.value = cfg.modelId ? `${cfg.provider ?? current?.settings?.provider ?? "anthropic"}:${cfg.modelId}` : "";
	updateProviderCaption(wsModel, "wsmodelprovider");
	fillThinkingSelect(wsThinking, undefined, "Use global");
	wsThinking.value = cfg.thinkingLevel ?? "";
	wsLimit.value = cfg.contextLimit ?? "";
	wsMaxTurns.value = cfg.maxTurns ?? "";
	wsLimit.placeholder = current ? `Use global (${current.settings.contextLimit})` : "Use global";
	wsMaxTurns.placeholder = current ? `Use global (${current.settings.maxTurns})` : "Use global";
	wsVoice.checked = cfg.voiceTools === true;
	wsScope.value = msg.scope ?? cfg.scope ?? "folder";
	wsInternet.checked = (msg.internet ?? cfg.internet) === true;
	wsPushAllow.checked = cfg.pushWithoutAsking === true;
	wsCodemode.checked = cfg.codemode === true;
	wsMcpNames = msg.mcp.map((s) => s.name);
	wsMcp.textContent = "";
	if (wsMcpNames.length === 0) wsMcp.textContent = "No MCP servers configured.";
	for (const s of msg.mcp) {
		const label = document.createElement("label");
		label.className = "wsmcp-row";
		const box = document.createElement("input");
		box.type = "checkbox";
		box.value = s.name;
		// On/off comes from the server (s.disabled), which knows the folder's allowlist or legacy list.
		box.checked = !s.disabled;
		label.append(box, " " + s.name + " (" + s.state + ")");
		wsMcp.appendChild(label);
	}
	formStatus(wsCfgMsg, msg.warning ? msg.warning : "", msg.warning ? "warn" : "info");
	if (wsDeleteHint) wsDeleteHint.textContent = `Deletes /workspace/${msg.folder} and everything in it. ${msg.chats} chat(s) in this folder will be hidden (their history is kept). This cannot be undone. Needs the app token: unlock in Settings first.`;
	if (wsDeleteMsg) formStatus(wsDeleteMsg, "");
	if (wsRenameMsg) formStatus(wsRenameMsg, "");
	if (wsRenameHint) wsRenameHint.textContent = `Renames /workspace/${msg.folder}. Its files, ${msg.chats} chat(s) and settings move with it, so everything keeps working under the new name. You can rename it back any time.`;
	snapshotWsForms();
}
document.getElementById("wsdelete").onclick = async () => {
	if (!wsFolder) return;
	const folder = wsFolder;
	if (!(await confirmAction({ title: `Delete folder "${folder}"?`, body: "The folder and its files are deleted permanently. Its chats are hidden; their history is kept on the server.", confirmLabel: "Delete folder", danger: true, typeToConfirm: folder, inputLabel: `Type ${folder} to confirm` }))) return;
	formStatus(wsDeleteMsg, "Deleting…", "info");
	void wsRequester.request({ type: "folder.delete", folder }).catch(() => {});
};
document.getElementById("wsrename").onclick = () => {
	if (!wsFolder) return;
	const newFolder = wsNewName.value.trim();
	if (wsRenameMsg) formStatus(wsRenameMsg, "");
	if (!newFolder) { if (wsRenameMsg) formStatus(wsRenameMsg, "Type the new folder name first.", "warn"); return; }
	if (newFolder === wsFolder) { if (wsRenameMsg) formStatus(wsRenameMsg, "That is already the folder's name.", "warn"); return; }
	if (wsRenameMsg) formStatus(wsRenameMsg, "Renaming…", "info");
	void wsRequester.request({ type: "folder.rename", folder: wsFolder, newFolder }).catch(() => {});
};
function showWorkspaceAgents(msg) {
	if (msg.folder !== wsFolder) return;
	wsAgents.value = msg.found ? msg.text : "";
	updateAgentsCount();
	formStatus(wsAgentsMsg, msg.found ? "" : "No AGENTS.md in this folder yet.", msg.found ? "info" : "warn");
	snapshotWsForms();
}
document.getElementById("wsclose").onclick = () => globalDlg.close();
document.getElementById("wssaveall").onclick = () => {
	document.getElementById("wscfgform").requestSubmit();
	document.getElementById("wsagentsform").requestSubmit();
};
document.getElementById("wscfgform").onsubmit = (e) => {
	e.preventDefault();
	// Saves an allowlist (enabledMcp) and clears the legacy disabledMcp list.
	const enabledMcp = [...wsMcp.querySelectorAll("input[type=checkbox]")].filter((b) => b.checked).map((b) => b.value);
	const wsParsed = parseModelValue(wsModel.value);
	const config = {
		provider: wsModel.value ? wsParsed.provider : null,
		modelId: wsModel.value ? wsParsed.modelId : null,
		thinkingLevel: wsThinking.value || null,
		contextLimit: wsLimit.value === "" ? null : Number(wsLimit.value),
		maxTurns: wsMaxTurns.value === "" ? null : Number(wsMaxTurns.value),
		enabledMcp,
		disabledMcp: null,
		voiceTools: wsVoice.checked,
		scope: wsScope.value,
		internet: wsInternet.checked,
		pushWithoutAsking: wsPushAllow.checked,
		codemode: wsCodemode.checked,
	};
	formStatus(wsCfgMsg, "Saving…", "info");
	void wsRequester.request({ type: "workspace.set-config", folder: wsFolder, config }).catch(() => {});
};
document.getElementById("wsagentsform").onsubmit = (e) => {
	e.preventDefault();
	formStatus(wsAgentsMsg, "Saving…", "info");
	void wsRequester.request({ type: "workspace.agents-save", folder: wsFolder, text: wsAgents.value }).catch(() => {});
};
let current = null;
function showSettings(msg) {
	const previousTtsEmotion = current?.ttsEmotion;
	current = msg;
	// A changed Voice style drops the replay cache at once (the speechCacheKey check would refuse a
	// wrong-emotion replay regardless); an unchanged echo keeps instant replay.
	if (previousTtsEmotion !== undefined && msg.ttsEmotion !== undefined && previousTtsEmotion !== msg.ttsEmotion) { cachedSpeech = null; cachedSpeechKey = ""; }
	// About shows the running version (updates are applied host-side with scripts/update.sh).
	const verEl = document.getElementById("appversion");
	if (verEl) {
		const sha = msg.gitSha && msg.gitSha !== "unknown" ? ` (${String(msg.gitSha).slice(0, 7)})` : "";
		const verText = msg.version ? `Version ${msg.version}${sha}` : "";
		verEl.textContent = verText;
		sideVersion.textContent = verText;
	}
	if (msg.gitRemoteUrl !== undefined && document.activeElement !== gitRemoteInput) {
		gitRemoteInput.value = msg.gitRemoteUrl;
		formStatus(gitRemoteMsg, msg.gitRemoteUrl ? "Saved." : "No remote set. github_push will say so.", msg.gitRemoteUrl ? "ok" : "warn");
	}
	if (msg.ttsUrl !== undefined && document.activeElement !== ttsUrlInput) ttsUrlInput.value = msg.ttsUrl;
	if (msg.sttUrl !== undefined && document.activeElement !== sttUrlInput) sttUrlInput.value = msg.sttUrl;
	if (msg.ttsEmotion !== undefined && ttsEmotionSelect && document.activeElement !== ttsEmotionSelect) ttsEmotionSelect.value = msg.ttsEmotion;
	fillModelSelect(modelSelect, msg.models);
	fillModelSelect(reviewerSelect, msg.models, "Reviewer: same as chat");
	fillModelSelect(chatModelSelect, msg.models, "Use default");
	showChatModel(lastChatModel);
	// Reviewer names without the window suffix: keep the grouped options, only their text is long. Rebuild short.
	reviewerSelect.textContent = "";
	reviewerSelect.appendChild(new Option("Reviewer: same as chat", ""));
	for (const m of msg.models) {
		const o = document.createElement("option");
		o.value = modelValue(m);
		o.textContent = `${PROVIDER_LABELS[m.provider ?? "anthropic"] ?? m.provider ?? ""}: ${m.name}`;
		reviewerSelect.appendChild(o);
	}
	modelSelect.value = `${msg.settings.provider ?? "anthropic"}:${msg.settings.modelId}`;
	updateProviderCaption(modelSelect, "modelprovider");
	const selInfo = msg.models.find((x) => x.id === msg.settings.modelId && (x.provider ?? "anthropic") === (msg.settings.provider ?? "anthropic"));
	fillThinkingSelect(thinkingSelect, selInfo?.thinkingLevels, undefined);
	thinkingSelect.value = msg.settings.thinkingLevel ?? "off";
	limitInput.value = msg.settings.contextLimit;
	maxTurnsInput.value = msg.settings.maxTurns;
	maxSubagentsInput.value = msg.settings.maxSubagents ?? 4;
	formStatus(settingsMsg, "Saved.", "ok");
}
const thinkingSelect = document.getElementById("thinking");
modelSelect.onchange = () => {
	updateProviderCaption(modelSelect, "modelprovider");
	const _info = current?.models.find((x) => x.id === parseModelValue(modelSelect.value).modelId && (x.provider ?? "anthropic") === parseModelValue(modelSelect.value).provider);
	fillThinkingSelect(thinkingSelect, _info?.thinkingLevels, undefined);
	if (thinkingSelect.selectedOptions[0]?.disabled) thinkingSelect.value = "off";
	const parsed = parseModelValue(modelSelect.value);
	const m = current?.models.find((x) => x.id === parsed.modelId && (x.provider ?? "anthropic") === parsed.provider);
	if (m) limitInput.value = m.contextWindow - 16384;
	formStatus(settingsMsg, "Not applied yet.", "warn");
};
limitInput.oninput = () => (formStatus(settingsMsg, "Not applied yet.", "warn"));
maxTurnsInput.oninput = () => (formStatus(settingsMsg, "Not applied yet.", "warn"));
maxSubagentsInput.oninput = () => (formStatus(settingsMsg, "Not applied yet.", "warn"));
const instrText = document.getElementById("instrtext");
const instrMsg = document.getElementById("instrmsg");
document.getElementById("instrform").onsubmit = (e) => {
	e.preventDefault();
	formStatus(instrMsg, "Saving…", "info");
	void wsRequester.request({ type: "settings.chat-instructions", text: instrText.value }).catch(() => {});
};
// Schedules for this chat (PLAN SE1). The server broadcasts the full list; this chat's rows are filtered by openId.
const schedText = document.getElementById("schedtext");
const schedKind = document.getElementById("schedkind");
const schedMsg = document.getElementById("schedmsg");
const schedList = document.getElementById("schedlist");
const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
function schedKindRows() {
	const kind = schedKind.value;
	document.getElementById("sched-every-row").hidden = kind !== "every";
	for (const row of document.querySelectorAll(".sched-when-row")) row.hidden = kind === "every";
	for (const row of document.querySelectorAll(".sched-wd-row")) row.hidden = kind !== "weekly";
}
schedKind.onchange = schedKindRows;
schedKindRows();
function timingLabel(t) {
	if (t.kind === "every") return `every ${t.everySeconds / 60} min`;
	if (t.kind === "daily") return `daily ${t.time} (${t.timeZone})`;
	return `weekly ${t.time} (${t.timeZone})`;
}
function showSchedules(list) {
	schedList.textContent = "";
	const mine = (Array.isArray(list) ? list : []).filter((s) => String(s.chatId) === String(openId));
	if (schedCountEl) schedCountEl.textContent = mine.length ? ` (${mine.length})` : "";
	if (mine.length === 0) {
		const p = document.createElement("p");
		p.className = "sched-meta";
		p.textContent = "No schedules for this chat yet.";
		schedList.appendChild(p);
		return;
	}
	for (const s of mine) {
		const row = document.createElement("div");
		row.className = "sched-row" + (s.paused ? " paused" : "");
		const title = document.createElement("div");
		title.className = "sched-title";
		title.textContent = s.title;
		const meta = document.createElement("div");
		meta.className = "sched-meta";
		const next = s.paused ? "paused" : "next " + new Date(s.nextRunAt).toLocaleString();
		meta.textContent = `${timingLabel(s.timing)} · ${next}` + (s.lastOutcome ? ` · last: ${s.lastOutcome}` : "");
		const actions = document.createElement("div");
		actions.className = "sched-actions";
		const mk = (label, type) => {
			const b = document.createElement("button");
			b.type = "button";
			b.className = label === "Delete" ? "btn btn-sm btn-danger" : "btn btn-sm";
			b.textContent = label;
			b.onclick = () => void wsRequester.request({ type, id: s.id }).catch(() => {});
			return b;
		};
		actions.append(mk(s.paused ? "Resume" : "Pause", "schedule.toggle"), mk("Run now", "schedule.run"), mk("Delete", "schedule.delete"));
		row.append(title, meta, actions);
		schedList.appendChild(row);
	}
}
document.getElementById("schedform").onsubmit = (e) => {
	e.preventDefault();
	const content = schedText.value.trim();
	if (!content) { formStatus(schedMsg, "Write a prompt first.", "warn"); return; }
	const kind = schedKind.value;
	let timing;
	if (kind === "every") {
		const mins = Math.max(1, Math.floor(Number(document.getElementById("schedminutes").value) || 0));
		timing = { kind: "every", everySeconds: mins * 60 };
	} else {
		const time = document.getElementById("schedtime").value || "09:00";
		const timeZone = document.getElementById("schedtz").value.trim() || localTz;
		if (kind === "daily") timing = { kind: "daily", time, timeZone };
		else {
			const weekdays = [...document.querySelectorAll(".schedwd:checked")].map((c) => Number(c.value));
			if (weekdays.length === 0) { formStatus(schedMsg, "Pick at least one day.", "warn"); return; }
			timing = { kind: "weekly", time, timeZone, weekdays };
		}
	}
	formStatus(schedMsg, "Adding…", "info");
	void wsRequester.request({ type: "schedule.add", content, timing, chatId: openId }).catch(() => {});
	formStatus(schedMsg, "");
	schedText.value = "";
};
const gitRemoteForm = document.getElementById("gitremote");
const gitRemoteInput = document.getElementById("gitremoteurl");
const gitRemoteMsg = document.getElementById("gitremotemsg");
gitRemoteForm.onsubmit = (e) => {
	e.preventDefault();
	formStatus(gitRemoteMsg, "Saving…", "info");
	gitRemoteInput.blur();
	void wsRequester.request({ type: "settings.git-remote", url: gitRemoteInput.value }).catch(() => {});
};
// Voice server addresses (GUI settings; AUDIO_TTS_URL/AUDIO_STT_URL, else the legacy AUDIO_URL, are only
// the defaults). The server answers with settings and voice status.
const ttsUrlInput = document.getElementById("ttsurl");
const sttUrlInput = document.getElementById("stturl");
const ttsEmotionSelect = document.getElementById("ttsEmotion");
const audioUrlMsg = document.getElementById("audiomsg2");
let audioSaving = false;
document.getElementById("audioform").onsubmit = (e) => {
	e.preventDefault();
	audioSaving = true;
	formStatus(audioUrlMsg, "Saving…", "info");
	ttsUrlInput.blur();
	sttUrlInput.blur();
	if (ttsEmotionSelect) ttsEmotionSelect.blur();
	void wsRequester.request({ type: "audio.url", ttsUrl: ttsUrlInput.value, sttUrl: sttUrlInput.value, ttsEmotion: ttsEmotionSelect ? ttsEmotionSelect.value : "" }).catch(() => {});
};
document.getElementById("settings").onsubmit = (e) => {
	e.preventDefault();
	formStatus(settingsMsg, "Applying…", "info");
	const parsed = parseModelValue(modelSelect.value);
	void wsRequester.request({ type: "settings.set", provider: parsed.provider, modelId: parsed.modelId, thinkingLevel: thinkingSelect.value, contextLimit: Number(limitInput.value), maxTurns: Number(maxTurnsInput.value), maxSubagents: Number(maxSubagentsInput.value) }).catch(() => {});
};

// Anthropic key from the browser. The server never sends the key back, only where it comes from and its last four characters.
const keySource = document.getElementById("keysource");
const keyInput = document.getElementById("keyinput");
const keyMsg = document.getElementById("keymsg");
const keyClear = document.getElementById("keyclear");
let keyProvider = "anthropic";
let keyProviders = {};
function showKey(info, providers) {
	// Server sends { type:"auth", anthropic, providers }. Older shape: only anthropic.
	if (providers) keyProviders = providers;
	const currentInfo = providers?.[keyProvider] ?? info;
	const label = { browser: `entered in browser (${currentInfo.hint ?? ""})`, secret: "Docker secret", none: "none set" }[currentInfo.source] ?? currentInfo.source;
	keySource.textContent = label;
	keyClear.disabled = currentInfo.source !== "browser";
	formStatus(keyMsg, "");
	const sel = document.getElementById("keyprovider");
	if (sel) {
		sel.value = keyProvider;
		sel.onchange = () => { keyProvider = sel.value; keyInput.placeholder = { anthropic: "sk-ant-…", openai: "sk-…", meta: "Meta API key…" }[keyProvider] ?? "API key…"; showKey(currentInfo, keyProviders); };
	}
}
document.getElementById("keyform").onsubmit = (e) => {
	e.preventDefault();
	const key = keyInput.value.trim();
	if (!key) return formStatus(keyMsg, "Enter a key first.", "warn");
	formStatus(keyMsg, "Saving…", "info");
	void wsRequester.request({ type: "auth.set", key, provider: keyProvider }).catch(() => {});
	keyInput.value = "";
};
keyClear.onclick = async () => {
	const provider = keyProvider;
	if (!(await confirmAction({ title: "Remove the browser key?", body: "The browser-entered key is removed. The Docker secret is used again if one is set.", confirmLabel: "Remove key", danger: true }))) return;
	void wsRequester.request({ type: "auth.clear", provider }).catch(() => {});
};

// Secrets panel. Names and times only; the server never sends a value. Every change needs a recent app-token check.
const secretsList = document.getElementById("secretslist");
const secretsForm = document.getElementById("secretsform");
// ── Remote machines (SSH in the app) ─────────────────────────────────────────
const portalMsg = document.getElementById("portalmsg");
const portalStatusLine = document.getElementById("portalstatus");
const portalHosts = document.getElementById("portalhosts");
const portalAdd = document.getElementById("portaladd");
const portalTestOut = document.getElementById("portaltestout");
let portalScan = null;
function portalSend(payload) { void wsRequester.request(payload).catch(() => {}); }
document.getElementById("portalkeygen").onclick = async () => {
	const replacing = document.getElementById("portalpub").textContent !== "";
	if (replacing && !(await confirmAction({ title: "Replace SSH key?", body: "Every host that trusts the old key stops accepting the app's key until its authorized_keys is updated.", confirmLabel: "Replace key", danger: true }))) return;
	formStatus(portalMsg, "Creating key…", "info");
	portalSend({ type: "portal.keygen", replace: replacing });
};
document.getElementById("portalreplace").onclick = () => document.getElementById("portalkeygen").click();
document.getElementById("portalscanform").onsubmit = (e) => {
	e.preventDefault();
	const host = document.getElementById("portalscanhost").value.trim();
	const port = Number(document.getElementById("portalscanport").value.trim() || "22");
	formStatus(portalMsg, "Scanning…", "info");
	portalSend({ type: "portal.scan", host, port });
};
document.getElementById("portaladdform").onsubmit = (e) => {
	e.preventDefault();
	if (!portalScan) return;
	portalSend({
		type: "portal.host-add", scanId: portalScan.scanId,
		name: document.getElementById("portalname").value.trim(),
		user: document.getElementById("portaluser").value.trim(),
		confirmFingerprint: document.getElementById("portalconfirm").value.trim(),
	});
};
function showPortal(info) {
	// Any portal reply means the last add/remove/keygen finished, so the pending scan is no longer valid.
	portalScan = null;
	portalAdd.hidden = true;
	const hasKey = info.keyPresent === true;
	document.getElementById("portalpub").textContent = info.publicKey || "(no key yet)";
	document.getElementById("portalfp").textContent = info.fingerprint || "";
	document.getElementById("portalkeygen").hidden = hasKey;
	document.getElementById("portalkeygen").disabled = !info.reauthed;
	document.getElementById("portalreplace").hidden = !hasKey;
	document.getElementById("portalreplace").disabled = !info.reauthed;
	const parts = [];
	parts.push(info.configured ? (info.connected ? "SSH connected" : "SSH not connected") : "SSH not configured");
	if (info.error) parts.push(info.error);
	portalStatusLine.textContent = parts.join(" · ");
	portalHosts.replaceChildren();
	for (const h of info.hosts || []) {
		const li = document.createElement("li");
		li.textContent = `${h.name}  ${h.user}@${h.host}${h.port === 22 ? "" : ":" + h.port}  ${h.fingerprint}  `;
		const test = document.createElement("button");
		test.type = "button";
		test.className = "btn btn-sm";
		test.textContent = "Test";
		test.onclick = () => { formStatus(portalMsg, "Testing…", "info"); portalSend({ type: "portal.test", name: h.name }); };
		const remove = document.createElement("button");
		remove.type = "button";
		remove.className = "btn btn-sm btn-danger";
		remove.textContent = "Remove";
		remove.disabled = !info.reauthed;
		remove.onclick = async () => {
			if (!(await confirmAction({ title: `Remove host "${h.name}"?`, body: "The host and its saved SSH settings are removed from this app.", confirmLabel: "Remove host", danger: true }))) return;
			portalSend({ type: "portal.host-remove", name: h.name });
		};
		li.append(test, " ", remove);
		portalHosts.append(li);
	}
	if (!info.hosts || info.hosts.length === 0) {
		const li = document.createElement("li");
		li.className = "muted";
		li.textContent = "No hosts yet.";
		portalHosts.append(li);
	}
	document.getElementById("portalscanform").querySelector("button").disabled = !hasKey;
	document.getElementById("portaladdsubmit").disabled = !info.reauthed;
	if (!info.reauthed) formStatus(portalMsg, "Creating a key, scanning, adding or removing a host needs the app token. Unlock at the top of Settings.", "warn");
	else formStatus(portalMsg, "");
}
function showPortalScan(scan) {
	portalScan = scan;
	portalAdd.hidden = false;
	document.getElementById("portalscanresult").textContent =
		`Host key of ${scan.host}${scan.port === 22 ? "" : ":" + scan.port} (${scan.keyType}): ${scan.fingerprint}. Compare with the server: run ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub on it. Type the fingerprint below only if it matches.`;
	document.getElementById("portalconfirm").value = "";
	formStatus(portalMsg, "");
}
const secretsMsg = document.getElementById("secretsmsg");
const secretsNote = document.getElementById("secretsnote");
const grantList = document.getElementById("grantlist");
const grantsBox = document.getElementById("grantsbox");
const GRANT_SECRET = "github_repo_token";
function renderGrants(info) {
	grantList.replaceChildren();
	const hasSecret = info.names.some((s) => s.name === GRANT_SECRET);
	grantsBox.hidden = !(info.available && hasSecret);
	if (grantsBox.hidden) return;
	const granted = info.grants || {};
	for (const folder of info.folders || []) {
		const li = document.createElement("li");
		const box = document.createElement("input");
		box.type = "checkbox";
		box.checked = (granted[folder] || []).includes(GRANT_SECRET);
		box.disabled = !info.reauthed;
		box.onchange = () => {
			void wsRequester.request({ type: "secrets.grant", name: GRANT_SECRET, folder, on: box.checked }).catch(() => {});
		};
		const label = document.createElement("label");
		label.append(box, " ", folder === "" ? "workspace root" : folder);
		li.append(label);
		grantList.append(li);
	}
}
function showSecrets(info) {
	setUnlockLeft(info.reauthed ? info.reauthLeftMs : 0);
	formStatus(unlockMsg, "");
	// A successful unlock. Errors are toasts now; the status line just shows connected.
	if (info.reauthed) setStatus("ok");
	secretsList.replaceChildren();
	renderGrants(info);
	if (!info.available) {
		secretsNote.textContent = "The secret store is off on this host: the master key file is missing. Run the one-time host setup (docs/DESIGN.md).";
		secretsForm.hidden = true;
		return;
	}
	secretsForm.hidden = false;
	for (const s of info.names) {
		const li = document.createElement("li");
		li.textContent = `${s.name}  (set ${new Date(s.updatedAt).toLocaleString()})`;
		const del = document.createElement("button");
		del.type = "button";
		del.className = "btn btn-sm btn-danger";
		del.textContent = "Remove";
		del.disabled = !info.reauthed;
		del.onclick = async () => {
			if (!(await confirmAction({ title: `Remove secret "${s.name}"?`, body: "The secret is deleted from the encrypted secret store.", confirmLabel: "Remove secret", danger: true }))) return;
			void wsRequester.request({ type: "secrets.remove", name: s.name }).catch(() => {});
		};
		li.append(" ", del);
		secretsList.append(li);
	}
	secretsNote.textContent = info.reauthed ? "Unlocked. Changes allowed for a few minutes." : "Names and dates only. Changing a secret needs your app token.";
	formStatus(secretsMsg, "");
}
secretsForm.onsubmit = (e) => {
	e.preventDefault();
	const name = document.getElementById("secretname").value.trim();
	const value = document.getElementById("secretvalue").value;
	document.getElementById("secretvalue").value = "";
	formStatus(secretsMsg, "Saving…", "info");
	void wsRequester.request({ type: "secrets.set", name, value }).catch(() => {});
};

// MCP servers panel. Text is set with textContent only; server names and errors come from the server.
const mcpList = document.getElementById("mcplist");
const mcpErrors = document.getElementById("mcperrors");
const mcpMsg = document.getElementById("mcpmsg");
let mcpConfigs = {};
let mcpEditing = null; // name of the server being edited, or null when adding
function setMcpEditing(name) {
	mcpEditing = name;
	document.getElementById("mcpname").readOnly = !!name;
	document.getElementById("mcpsubmit").textContent = name ? "Save changes" : "Add server";
	document.getElementById("mcpcancel").hidden = !name;
	if (!name) {
		for (const id of ["mcpname", "mcptarget", "mcpargs"]) document.getElementById(id).value = "";
		document.getElementById("mcpinternet").checked = false;
	}
}
document.getElementById("mcpcancel").onclick = () => { setMcpEditing(null); formStatus(mcpMsg, ""); };
function editMcp(name) {
	const cfg = mcpConfigs[name] ?? {};
	setMcpEditing(name);
	document.getElementById("mcpname").value = name;
	document.getElementById("mcptarget").value = cfg.url ?? cfg.command ?? "";
	document.getElementById("mcpargs").value = Array.isArray(cfg.args) ? cfg.args.join(" ") : "";
	document.getElementById("mcpinternet").checked = cfg.internet === true;
	formStatus(mcpMsg, "Editing. Headers and env are kept as they are.", "info");
	document.getElementById("mcptarget").focus();
}
function showMcp(info) {
	mcpConfigs = info.configs ?? {};
	document.getElementById("mcpcount").textContent = info.servers.length ? `(${info.servers.length})` : "";
	mcpList.replaceChildren();
	for (const s of info.servers) {
		const li = document.createElement("li");
		const text = document.createElement("span");
		text.textContent = `${s.name} · ${s.kind} · ${s.toolCount} tool${s.toolCount === 1 ? "" : "s"} · `;
		const state = document.createElement("span");
		state.className = "status-chip state-" + s.state;
		state.textContent = s.state + (s.error ? `: ${s.error}` : "");
		if (mcpConfigs[s.name]?.internet === true) text.textContent += "internet on · ";
		// ssh-<host> entries follow the app's SSH host list, and built-in entries are managed here: neither can be edited or removed here.
		const managed = s.kind === "ssh" || s.name === "portal";
		const edit = document.createElement("button");
		edit.type = "button";
		edit.className = "btn btn-sm";
		edit.textContent = "Edit";
		edit.onclick = () => editMcp(s.name);
		const reconnect = document.createElement("button");
		reconnect.type = "button";
		reconnect.className = "btn btn-sm";
		reconnect.textContent = "Reconnect";
		reconnect.onclick = () => void wsRequester.request({ type: "mcp.reconnect", name: s.name }).catch(() => {});
		const remove = document.createElement("button");
		remove.type = "button";
		remove.className = "btn btn-sm btn-danger";
		remove.textContent = "Remove";
		remove.onclick = async () => {
			if (await confirmAction({ title: `Remove MCP server "${s.name}"?`, body: "The server entry is removed and the server is stopped.", confirmLabel: "Remove server", danger: true })) void wsRequester.request({ type: "mcp.remove", name: s.name }).catch(() => {});
		};
		edit.disabled = remove.disabled = !isUnlocked();
		const buttons = managed ? [reconnect] : [edit, reconnect, remove];
		li.append(text, state, ...buttons);
		mcpList.appendChild(li);
	}
	if (!info.servers.length) mcpList.textContent = "No MCP servers configured.";
	mcpErrors.textContent = info.configErrors.length ? "Problems in mcp.json: " + info.configErrors.join("; ") : "";
	formStatus(mcpMsg, "");
}
document.getElementById("mcpform").onsubmit = (e) => {
	e.preventDefault();
	const name = document.getElementById("mcpname").value.trim();
	const target = document.getElementById("mcptarget").value.trim();
	const args = document.getElementById("mcpargs").value.trim();
	if (!name || !target) return formStatus(mcpMsg, "Enter a name and a URL or program.", "warn");
	const isUrl = /^https?:\/\//.test(target);
	// When editing, keep the other fields (headers, env, flags) and replace only the target and arguments.
	const base = mcpEditing ? { ...(mcpConfigs[mcpEditing] ?? {}) } : {};
	delete base.url; delete base.command; delete base.args; delete base.internet;
	// Internet access applies to local programs only; it is stored per server in mcp.json.
	const internet = document.getElementById("mcpinternet").checked && !isUrl;
	const config = isUrl
		? { ...base, url: target }
		: { ...base, command: target, ...(args ? { args: args.split(/\s+/) } : {}), ...(internet ? { internet: true } : {}) };
	formStatus(mcpMsg, mcpEditing ? "Saving…" : "Connecting…", "info");
	void wsRequester.request({ type: mcpEditing ? "mcp.update" : "mcp.add", name, config }).catch(() => {});
	if (mcpEditing) setMcpEditing(null);
	else {
		for (const id of ["mcpname", "mcptarget", "mcpargs"]) document.getElementById(id).value = "";
		document.getElementById("mcpinternet").checked = false;
	}
};
