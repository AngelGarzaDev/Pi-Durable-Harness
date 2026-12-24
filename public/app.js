// Browser client: chat list, transcript, settings, and chat actions (send, steer, fork).
import { isReviewContinuation } from "./views/review-view.js";
import { isKeepGoingContinuation } from "./views/keep-going-view.js";
import { stripVoiceMarker } from "./views/spoken-view.js";
import { isTurnLimitContinuation } from "./views/turn-limit-view.js";
import { answerMessage, questionHint, optionForKey } from "./views/ask-view.js";
import { speechCacheKey, speechVoiceKey } from "./views/voice-view.js";
import { createPlayer, wavToPcm16 } from "./voice/player.js";
import { createCapture } from "./voice/capture.js";
import { createConversation } from "./voice/conversation.js";
import { createBargeIn } from "./voice/barge-in.js";
import { createDebugCapture } from "./voice/debug-capture.js";
import { createVoiceSocket } from "./voice/socket.js";
import { pushDecisionMessage, pushSummaryLine, commitLine, fileLine, PUSH_CHOICES } from "./views/push-view.js";
import { renderMarkdown, enhanceCode } from "./views/markdown-view.js";
import { toolSummary, extractEvidenceId } from "./views/tool-view.js";
import { pairSteps, summarizeRun, formatWorkSummary, diffCounts, tailLines, targetOf } from "./views/run-view.js";
import { pillFor } from "./views/event-view.js";
import { kindClass, kindForAssistantPhase, kindForTool, kindForUser } from "./views/kind-view.js";
import { kindIcon } from "./views/kind-icons.js";
import { formatTurnHead, startsTurn, summarizeTurn, turnFirstLine } from "./views/turn-view.js";
import { blockSignature, reconcileChildren } from "./block-cache.js";
import { delegateCallInfo, delegateResultInfo, delegateCallLabel, delegateResultLabel, delegateReportInfo, runningSubagentText, openSubagentMessage, cancelSubagentMessage, subagentCountsText, SUBAGENT_ICON } from "./views/delegate-view.js";
import { liveBlocksOf, liveSignature } from "./views/live-view.js";
import { groupByFolder, visibleChatPairs, CHAT_PREVIEW_COUNT } from "./chat-order.js";
import { orderFolderGroups } from "./folder-pins.js";
import { sidebarSections, filterSidebarGroups, firstMatchId, folderOptions, settingsFolderOptions, NEW_FOLDER_OPTION, parseRail, RAIL_KEY, RAIL_WIDTH, chatInitials } from "./views/sidebar-view.js";
import { tryLocalGet, tryLocalSet } from "./storage-parse.js";
import { anchoredScrollTop, anchorRelease, anchorScrollTop, anchorStillHeld, followAfterScroll, followAfterResize, pickAnchorEntryId, shouldLoadEarlier } from "./scroll-follow.js";
import { workingText, workingDetailText, workingLabelFor, workingByIdFromChats, folderActivityChats, unreadIdsFromWorkingFlip, attentionLabelFor, formatRelativeTime, formatAbsoluteDate, failedLabelFor, failedByIdFromChats } from "./views/working-view.js";
import { tabActivityState, tabTitle, iconHref } from "./views/tab-view.js";
import { statusState } from "./views/status-view.js";
import { forgetDismissedFor, messageDuration, noticeAction, noticeKey } from "./views/message-view.js";
import { createToastView, normalizeMessage } from "./views/toast-view.js";
import { createConfirmAction } from "./views/confirm-view.js";
import { ICONS } from "./views/icons-view.js";
import { chatStatsText, enforcementNotice } from "./views/chat-stats-view.js";
import { queuedCards, queuedDeleteMessage, queuedSteerNowMessage, queuedDeliverNowMessage, restoredComposerValue } from "./views/steer-view.js";
import { waitingCount, dockHeaderText } from "./views/dock-view.js";
import { contextRing, modelChipText, usageRows, formatElapsed, folderLabelText, isUnfiledFolder } from "./views/header-view.js";
import { notificationsFor, liveKeys, attentionLiveKeys, notifyPromptNeeded, notifyDeniedPendingSignature, backgroundPendingSignature, notifySuppressedByDedupeSignature, durationForKind, finishedNotifications } from "./views/notify-view.js";
import { CHAT_WIDTH_KEY, CHAT_WIDTH_STEP, clampChatWidth, parseChatWidth } from "./chat-width.js";
import { LAST_CHAT_KEY, lastChatDecision } from "./last-chat.js";
import { normalizeShowMode, readShowMode, showFilterClass, writeShowMode, boxesExpandedByDefault } from "./views/show-filter.js";
import { jumpTicks, tickClass } from "./views/jump-rail.js";
import { agentsCountText } from "./agents-count.js";
import { attachCodeSelection } from "./code-selection.js";
import {
	appState, pageBuild, out, status, brandDot, pendingFormStatusEls,
	titleEl, BASE_TITLE, crumbEl, panelEl, panelBtn, panelCloseBtn,
	phoneMq, chatsBtn, chatsClose, tabButtons, tabSections, folderNoteEl,
	openFolderBtn, schedCountEl, modelChipEl, ctxRingEl, ringFillEl, ctxPctEl,
	usageListEl, workingElapsedEl, branchBtn, deleteBtn, chatList, chatSearch,
	sideVersion, railBtn, railNew, wsFolderNav, wsFolderBody, wsFolderEmpty,
	dismissedNoticeKeys, answered, notifiedKeys, questionsEl, pushesEl, dockEl,
	dockheadEl, dockAnnounceEl, announcedDockKeys, queuedEl, subagentsEl, subagentBannerEl,
	subagentBannerTextEl, decided, openTools, runOpen, closedTools, closedRuns, blockCache, viewPatchStore, collapsedKey,
	expandedKey, chatsEl, splitEl, unreadKey, debugMetricsBox, debugMetricsOut,
	renderMetrics, input, convoBtn, voicedebugBtn, voicedebugdownloadBtn,
	audioMsg, MIC_MAX_MS, CONVO_ADVANCE_DELAY_MS, CONVO_THINKING_GRACE_MS, SPEAK_TIMEOUT_MS, SPEECH_CHUNK_CHARS,
	SPEECH_CACHE_MAX_CHUNKS, SPEECH_CACHE_MAX_BYTES, notifyBox, notifyBar, notifyAllow, notifyNotNow,
	MAX_FOLDER_BYTES, attachMenu, newFolder, newMsg, reviewBox,
	reviewerSelect, chatModelSelect, PROVIDER_LABELS, THINKING_LEVELS, keepBox, keepMax,
	bcBox, bcProtected, bcLatest, bcKeepRecent, bcTurnAligned, delegatesBox, thinkingChat, modelSelect, limitInput, maxTurnsInput,
	maxSubagentsInput, lanAllowInput, settingsMsg, globalDlg, unlockBar, unlockState, unlockForm,
	unlockTokenInput, unlockMsg, unlockChip, settingsNav, gatedSettingsSections, voiceKeys,
	voiceForm, voiceLabel, voiceMsg, voiceNew, voiceKey, wsTitle,
	wsModel, wsThinking, wsLimit, wsMaxTurns, wsMcp, wsCfgMsg,
	wsVoice, wsScope, wsInternet, wsPushAllow, wsAgents,
	wsAgentsMsg, wsAgentsCount, wsDeleteMsg, wsDeleteHint, wsRenameMsg, wsRenameHint,
	wsNewName, wsFooter, wsDiscard, thinkingSelect, instrText, instrMsg,
	schedText, schedKind, schedMsg, schedList, localTz, gitRemoteForm,
	gitRemoteInput, gitRemoteMsg, githubReposList, githubPairForm, githubPairRepo, githubPairSecret,
	githubPairMsg, githubTestRepo, githubTestToken, githubTestBtn, ttsUrlInput, sttUrlInput, ttsEmotionSelect, audioUrlMsg, ttsModelInput, ttsModelPick, ttsModelHint, ttsSampleFile, ttsSampleUploadBtn, ttsSampleDeleteBtn, ttsSampleMsg, ttsSampleStatus,
	keySource, keyInput, keyMsg, keyClear, customProvId, customProvName, customProvBaseUrl, customProvModels,
	customProvContext, customProvMaxTokens, customProvKey, customProvMsg, customProvList, secretsList, secretsForm,
	portalMsg, portalStatusLine, portalHosts, portalAdd, portalTestOut, secretsMsg,
	secretsNote, grantList, grantsBox, GRANT_SECRET, mcpList, mcpErrors,
	mcpMsg,
} from "./state.js";
import { connect, initApi, makeRequestId, sendMsg, wsRequester } from "./api.js";
// Socket lifecycle, sendMsg (PR3-2 requestId stamping) and the wsRequester transport live
// in public/api.js (PR7-4), wired just below resetSocketState; the socket reconnects by
// itself after a drop and every send reads the live appState.ws.
// This page was loaded from one build; the server may now run another (a deploy). Show a bar so the user reloads.
function checkBuild(serverBuild) {
	if (!pageBuild || pageBuild === "__BUILD__" || pageBuild === serverBuild) return;
	document.getElementById("updatebar").hidden = false;
}
document.getElementById("updatereload").onclick = () => location.reload();

function resetSocketState() {
	// Runs on a dead socket (api.js onClose): supersede in-flight speech/TTS waits that will
	// never be answered, then exit Conversation. State lives in appState (state.js).
	try { voiceSocket?.close(); } catch {}
	appState.workingById = {}; // fresh server map follows on reconnect; stale flips must not renotify
	appState.ttsGen++;
	if (appState.ttsTimer) clearTimeout(appState.ttsTimer);
	appState.ttsTimer = null;
	const wasTtsPending = appState.ttsPending;
	if (appState.ttsPending) {
		appState.ttsPending = false;
		setVoiceMsg("Connection lost while reading.");
	}
	// Both waits can be outstanding: the "" variant must not overwrite the lost-while-reading
	// message above (wasTtsPending), though the sttPending reset still happens either way.
	if (!appState.ttsPending && appState.sttPending) {
		appState.sttPending = false;
		if (!wasTtsPending) setVoiceMsg("");
	}
	appState.ttsLate = false;
	appState.pendingText = null;
	appState.pendingSpeechTag = "";
	appState.pendingSpeechVoiceKey = "";
	appState.retiredTtsGen = null; // a dead socket will never deliver the retired response
	appState.pendingBlockedPlay = null; // a dead socket leaves no blocked chunk to gesture-resume
	invalidateSpeechSequence(); // a dead socket will never deliver chunked speech either
	viewPatchStore.reset();
	appState.viewSettings = {};
	appState.lastViewResyncAt = -10000;
	appState.deadSpeechChunks = null;
	exitConversation();
	setStatus("off", "disconnected, reconnecting…");
}
initApi({ onMessage: handleMessage, onOpen: () => setStatus("ok"), onClose: resetSocketState });
connect();
// Drag-selecting inside a code/tool box stays inside that box (public/code-selection.js).
attachCodeSelection(out);
// The header status: text plus a coloured dot (data-state is read by the CSS).
const toastView = createToastView(document.getElementById("toast"), undefined, { politeEl: document.getElementById("toastpolite"), alertEl: document.getElementById("toastalert") });
function toast(text, tone) { toastView.show(text, tone); }
// Panel saves await wsRequester promises; their transport failures (30s timeout, socket
// close, send on a dead socket) produce NO server reply, so without a catch they vanished
// silently and pending "Saving…" statuses stuck forever. reportSaveError surfaces those —
// tagged serverReported failures are skipped because the global result/error handler
// (onGenericResultError / the audioSaving branch) already toasted them.
function reportSaveError(err) {
	if (err && typeof err === "object" && /** @type {{ serverReported?: unknown }} */ (err).serverReported) return;
	toast(err instanceof Error && err.message ? err.message : "Request failed. Please try again.", "error");
}
// CHAT-RENAME: click the header title to rename the open chat inline.
// Enter/blur commits, Esc cancels. Display-only: sends chat.rename,
// which sets the app-side title; the conversation itself is untouched.
titleEl.addEventListener("click", () => {
	const chatId = appState.openId;
	if (chatId === null || chatId === undefined) return;
	if (titleEl.querySelector("input")) return;
	const current = titleEl.textContent;
	const input = document.createElement("input");
	input.type = "text";
	input.value = current;
	input.maxLength = 80;
	input.setAttribute("aria-label", "Chat title");
	titleEl.textContent = "";
	titleEl.appendChild(input);
	input.focus();
	input.select();
	let done = false;
	const cancel = () => { if (done) return; done = true; titleEl.textContent = current; };
	const commit = () => {
		if (done) return;
		done = true;
		const next = input.value.trim();
		titleEl.textContent = current;
		if (!next || next === current) return;
		void wsRequester.request({ type: "chat.rename", conversationId: chatId, title: next }).then(() => { if (appState.openId === chatId && !titleEl.querySelector("input")) titleEl.textContent = next; }).catch(reportSaveError);
	};
	input.addEventListener("keydown", (e) => {
		if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); cancel(); }
		else if (e.key === "Enter") commit();
	});
	input.addEventListener("blur", commit);
});
// Per-form status spans (PR1-2): target is the form-status span itself (or a form holding one); the tone colours it via .form-status CSS. Persists (no auto-clear), except pending ("…") texts, which are tracked and cleared on a generic error while final messages persist.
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
// Chat panel drawer (Phase 4): a body-level aside after #main, outside #top. Defined here so the
// panel wiring below can use it without hitting a temporal-dead-zone const. The model chip, context
// ring, elapsed timer, Usage tab and branch/delete footer are wired from these elements below.
// Chats drawer (Phase 7 Card 7B): #chats doubles as a phone-only drawer. phoneMq is the single
// viewport helper, used only where JS must know the width (drawer guard, rail + splitter bypass,
// Ctrl+K). Declared here so the load-time rail wiring below can use the drawer safely.
ringFillEl.setAttribute("pathLength", "1");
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
openFolderBtn.onclick = () => { if (appState.openFolder) openWorkspace(appState.openFolder); };
// Settings Folders nav (Card 4C; was a <select> picker): these MUST be initialized here, above
// renderChats' first synchronous call (the init-time applyRail -> renderChats further down runs
// before the other ws consts), because renderChats rebuilds the per-folder nav buttons via
// syncFolderNav() on every render, including that first one. syncFolderNav therefore touches
// only these declarations (plus lastGroups, set by renderChats next to lastChats) and no later
// ws const — showSettingsSection/loadWorkspace are referenced only inside click handlers, which
// run long after those consts exist.
function folderNavButton(folder, foldersShown) {
	const btn = document.createElement("button");
	btn.type = "button";
	btn.dataset.section = "folders";
	btn.dataset.folder = folder;
	btn.textContent = folder;
	btn.classList.toggle("active", foldersShown && folder === appState.wsFolder);
	btn.onclick = async () => {
		// Reviewer MEDIUM: switching folders reloads the forms; with unsaved edits that silently
		// discards them. Route through the same discard confirmation as closing Settings.
		if (wsFormsDirty() && !(await confirmAction({ title: "Discard unsaved folder changes?", body: "The folder settings you edited have not been saved. Leaving them now discards those edits.", confirmLabel: "Discard changes", danger: true }))) return;
		appState.wsFolder = folder; showSettingsSection("folders"); loadWorkspace(folder);
	};
	return btn;
}
function syncFolderNav() {
	if (!wsFolderNav) return;
	const folders = settingsFolderOptions(appState.lastGroups);
	const foldersShown = /** @type {HTMLElement | null} */ (document.querySelector('.settings-panel[data-panel="folders"]'))?.hidden === false;
	wsFolderNav.textContent = "";
	if (folders.length === 0) appState.wsFolder = null;
	for (const folder of folders) wsFolderNav.appendChild(folderNavButton(folder, foldersShown));
	if (appState.wsFolder && !folders.includes(appState.wsFolder)) {
		// wsFolder is set but not yet among the rebuilt folders (a rename whose new name has
		// not arrived in a chats update yet): show it as a temporary nav button until the next
		// renderChats rebuilds the nav with the new name.
		const btn = folderNavButton(appState.wsFolder, foldersShown);
		btn.dataset.folder = appState.wsFolder;
		wsFolderNav.appendChild(btn);
	}
	if (appState.wsFolder) {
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
	const menu = /** @type {HTMLElement | null} */ (document.querySelector(".folder-menu:not([hidden])"));
	if (!menu) return;
	menu.hidden = true;
	const btn = /** @type {HTMLElement | null} */ (menu.closest(".folder-morewrap")?.querySelector(".folder-more"));
	btn?.setAttribute("aria-expanded", "false");
	if (restoreFocus) btn?.focus();
}
document.addEventListener("click", (e) => {
	if (document.querySelector(".folder-menu:not([hidden])") && !(e.target instanceof Element && e.target.closest(".folder-morewrap"))) closeOpenFolderMenu(false);
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeOpenFolderMenu(true); });
// Footer Delete (Phase 4): hidden for the main chat (the server refuses it too) and before any chat
// is open; refreshed wherever openId/mainChatId change (the open and chats handlers below).
function refreshDeleteChatBtn() {
	deleteBtn.hidden = !(appState.openId !== null && appState.mainChatId !== null && appState.openId !== appState.mainChatId);
}
branchBtn.onclick = async () => {
	if (appState.lastBranchEntryId === null) return;
	const entryId = appState.lastBranchEntryId;
	if (!(await confirmAction({ title: "Branch this chat?", body: "The new chat gets the history up to and including this message, and you switch to it. Files and folder stay shared.", confirmLabel: "Branch" }))) return;
	sendMsg({ type: "chat.fork", entryId });
};
deleteBtn.onclick = async () => {
	if (appState.openId === null) return;
	const id = appState.openId;
	if (!(await confirmAction({ title: "Delete this chat?", body: "It is hidden from the sidebar. Its history is kept on the server.", confirmLabel: "Delete", danger: true }))) return;
	sendMsg({ type: "chat.delete", conversationId: id });
};
// Last open chat (this browser only): every server-confirmed open is saved, and on a page load the
// saved chat is reopened once the first chat list confirms it still exists (public/last-chat.js).
// While a restore is pending, an `open` does not save: the server auto-opens the main chat on each
// new socket, and that must not clobber the saved chat before the restore decision runs.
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
/** @returns {any[]} */
function items(entry) {
	if (isReviewContinuation(entry) || isKeepGoingContinuation(entry) || isTurnLimitContinuation(entry)) return [];
	const pill = pillFor(entry);
	if (pill) return [{ cls: "pill", pill, text: pill.text, kind: pill.kind ?? "event" }];
	const msgs = Array.isArray(entry.model) ? entry.model : [];
	if (msgs.length === 0) return [{ cls: "other", label: "System event", text: "", kind: "event" }];
	const result = [];
	for (const [msgIndex, msg] of msgs.entries()) {
		if (msg.role === "system") continue;
		if (msg.role === "user") {
			const rawUserText = blockText(msg.content);
			const report = delegateReportInfo(entry, rawUserText);
			if (report) result.push({ cls: "user", label: report.label, text: rawUserText, kind: "subagent", report });
			else result.push({ cls: "user", label: "you", text: stripVoiceMarker(rawUserText), kind: entry.data?.whenBusy === "steer" || entry.data?.mode === "steer" ? "steer" : kindForUser(rawUserText) });
		} else if (msg.role === "toolResult" || msg.role === "tool") {
			const err = msg.isError ? " (error)" : "";
			const text = blockText(msg.content);
			// Subagent visibility: a delegate result is labelled with its role and outcome, and carries
			// its child chat id (msg.details, with the older "child chat N" text as fallback) so the row
			// can offer Open subagent. Details-less results (e.g. unknown role) keep the generic row.
			// The closed row's summary is empty (sum: ""): a subagent response collapses to one line by default
			// and its answer stays in the expandable body.
			const dinfo = msg.toolName === "delegate" ? delegateResultInfo(msg.details, msg.isError, text) : null;
			if (dinfo) result.push({ cls: msg.isError ? "tool-error" : "tool-result", label: delegateResultLabel(dinfo), text, kind: "subagent", sum: "", key: `${entry.id}:${result.length}`, delegate: dinfo, tool: msg.toolName ?? "", ok: !msg.isError });
			else if (msg.toolName === "codemode" && codemodeCallLines(msg.details).length > 0) {
				// Codemode visibility: the closed row summarises the script's nested calls and the
				// expanded body appends them after the script output (details.calls, in call order).
				const calls = codemodeCallLines(msg.details);
				const callsText = `codemode calls:\n${calls.join("\n")}`;
				const body = text ? `${text}\n\n${callsText}` : callsText;
				result.push({ cls: msg.isError ? "tool-error" : "tool-result", label: `result codemode${err}`, text: body, kind: msg.isError ? "error" : "work", sum: calls.join(", "), key: `${entry.id}:${result.length}`, tool: msg.toolName ?? "", ok: !msg.isError });
			} else if (msg.toolName === "ask_user") result.push({ cls: msg.isError ? "tool-error" : "tool-result", label: msg.isError ? "answer (error)" : "answer", text, kind: msg.isError ? "error" : "question", tool: msg.toolName, ok: !msg.isError });
			else result.push({ cls: msg.isError ? "tool-error" : "tool-result", label: `result ${msg.toolName ?? ""}${err}`, text, kind: kindForTool({ tool: msg.toolName ?? "", isError: msg.isError }), sum: (msg.toolName === "delegate" || msg.toolName === "delegate_wait") ? "" : undefined, key: `${entry.id}:${result.length}`, tool: msg.toolName ?? "", ok: !msg.isError });
		} else {
			const blocks = Array.isArray(msg.content) ? msg.content : [{ type: "text", text: String(msg.content ?? "") }];
			// Text in a message that also calls tools (or ends toolUse) is interim commentary while the
			// turn is still revolving; text in a text-only message is the turn's final reply.
			const hasToolCall = blocks.some((b) => b.type === "toolCall");
			for (const b of blocks) {
				const phase = hasToolCall || msg.stopReason === "toolUse" ? "interim" : "final";
				if (b.type === "thinking" && b.redacted) result.push({ cls: "thinking", kind: "thinking", label: "Thinking (hidden by the provider)", text: "", redacted: true });
				else if (b.type === "thinking") {
					// Empty/whitespace-only thinking (e.g. signature-only blocks) shows no row;
					// .text fallback covers providers that leave .thinking empty.
					const thinkText = typeof b.thinking === "string" && b.thinking.trim() ? b.thinking : typeof b.text === "string" ? b.text : "";
					if (thinkText.trim()) result.push({ cls: "thinking", kind: "thinking", label: "Thinking", text: thinkText, lines: thinkText.split("\n").length });
				} else if (b.type === "redacted_thinking") result.push({ cls: "thinking", kind: "thinking", label: "Thinking (hidden by the provider)", text: "", redacted: true });
				else if (b.type === "text" && b.text) result.push({ cls: "assistant", label: "claude", text: b.text, speak: true, phase, kind: kindForAssistantPhase(phase) });
				else if (b.type === "toolCall") {
					// Subagent visibility: a delegate call is labelled with its role and summarised by its
					// task text, not the JSON arguments blob. The full arguments stay as the row body.
					const cinfo = b.name === "delegate" ? delegateCallInfo(b.arguments) : null;
					if (cinfo) result.push({ cls: "tool-call", label: delegateCallLabel(cinfo), kind: "subagent", text: JSON.stringify(b.arguments ?? {}), sum: cinfo.task, key: `${entry.id}:${result.length}`, tool: b.name, args: b.arguments ?? {}, durationMs: msg.durationMs, msgKey: `${entry.id}:${msgIndex}` });
					else if (b.name === "ask_user") result.push({ cls: "tool-call", label: "question", kind: "question", text: (typeof b.arguments?.question === "string" && b.arguments.question ? b.arguments.question : JSON.stringify(b.arguments ?? {})) + (Array.isArray(b.arguments?.options) && b.arguments.options.length ? " - options: " + b.arguments.options.map((o) => typeof o === "string" ? o : (o?.label ?? o?.value ?? "")).filter(Boolean).join(" / ") : ""), tool: b.name, args: b.arguments ?? {}, durationMs: msg.durationMs, msgKey: `${entry.id}:${msgIndex}` });
					else result.push({ cls: "tool-call", label: `call ${b.name}`, kind: "work", text: JSON.stringify(b.arguments ?? {}), key: `${entry.id}:${result.length}`, tool: b.name, args: b.arguments ?? {}, durationMs: msg.durationMs, msgKey: `${entry.id}:${msgIndex}` });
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
function showNotice(text, kind = "transient", conversationId) {
	const el = document.getElementById("notice");
	const key = noticeKey(kind, conversationId, text);
	const action = noticeAction(key, appState.shownNoticeKey, dismissedNoticeKeys);
	if (action === "clear") {
		appState.shownNoticeKey = null;
		appState.shownNoticeKind = null;
		appState.shownNoticeConversationId = null;
		if (appState.noticeTimer !== null) { clearTimeout(appState.noticeTimer); appState.noticeTimer = null; }
		el.textContent = "";
		el.title = "";
		el.hidden = true;
		if (kind === "failure") forgetDismissedFor(dismissedNoticeKeys, kind, conversationId);
		else dismissedNoticeKeys.clear();
		return;
	}
	if (action === "suppress") {
		if (appState.shownNoticeKey && appState.shownNoticeKind === "failure" && appState.shownNoticeConversationId !== (conversationId ?? null)) {
			appState.shownNoticeKey = null;
			appState.shownNoticeKind = null;
			appState.shownNoticeConversationId = null;
			if (appState.noticeTimer !== null) { clearTimeout(appState.noticeTimer); appState.noticeTimer = null; }
			el.textContent = "";
			el.title = "";
			el.hidden = true;
		}
		return;
	}
	if (action === "keep") return;
	if (appState.noticeTimer !== null) { clearTimeout(appState.noticeTimer); appState.noticeTimer = null; }
	appState.shownNoticeKey = key;
	appState.shownNoticeKind = kind;
	appState.shownNoticeConversationId = conversationId ?? null;
	el.textContent = text;
	el.title = "Click to dismiss";
	el.hidden = false;
	const noticeMs = messageDuration(kind);
	appState.noticeTimer = Number.isFinite(noticeMs) ? setTimeout(() => {
		if (appState.shownNoticeKey === key) {
			if (kind === "failure") dismissedNoticeKeys.add(key);
			appState.shownNoticeKey = null;
			appState.shownNoticeKind = null;
			appState.shownNoticeConversationId = null;
			appState.noticeTimer = null;
			el.textContent = "";
			el.title = "";
			el.hidden = true;
		}
	}, noticeMs) : null;
}
function dismissNotice() {
	if (!appState.shownNoticeKey) return;
	if (appState.shownNoticeKind === "failure") dismissedNoticeKeys.add(appState.shownNoticeKey);
	appState.shownNoticeKey = null;
	appState.shownNoticeKind = null;
	appState.shownNoticeConversationId = null;
	if (appState.noticeTimer !== null) { clearTimeout(appState.noticeTimer); appState.noticeTimer = null; }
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
function resetWorkingTimer() {
	appState.workingSince = null;
	if (appState.workingTimer !== null) { clearInterval(appState.workingTimer); appState.workingTimer = null; }
	appState.workingDetailOpen = boxesExpandedByDefault(showFilterMode); // WORKMIN: default follows view mode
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
	if (busy && appState.workingSince === null) {
		appState.workingSince = Date.now();
		workingElapsedEl.textContent = `· ${formatElapsed(Date.now() - appState.workingSince)}`;
		appState.workingTimer = setInterval(() => {
			if (appState.workingSince === null) return;
			workingElapsedEl.textContent = `· ${formatElapsed(Date.now() - appState.workingSince)}`;
		}, 1000);
	} else if (!busy) {
		appState.workingSince = null;
		if (appState.workingTimer !== null) { clearInterval(appState.workingTimer); appState.workingTimer = null; }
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
	const button = /** @type {HTMLButtonElement} */ (document.getElementById("workingtext"));
	const pre = document.getElementById("workingdetail");
	const text = workingDetailText(appState.lastWorkingDetail);
	const enabled = appState.lastWorkingBusy && text !== null;
	const open = enabled && appState.workingDetailOpen;
	button.disabled = !enabled;
	pre.hidden = !open;
	button.setAttribute("aria-expanded", String(open));
	const next = text ?? "";
	if (pre.textContent !== next) pre.textContent = next;
}
function showWorkingDetail(detail, busy) {
	appState.lastWorkingDetail = detail;
	appState.lastWorkingBusy = busy;
	if (!busy) appState.workingDetailOpen = boxesExpandedByDefault(showFilterMode); // WORKMIN: next run default follows view mode
	renderWorkingDetail();
}

// Footer statistics under the composer (cost, tokens, cache hit rate, context fill), from the server's
// per-view stats payload; hidden until the chat has billed usage or context to show. The ctx percentage
// is its own span so it can be coloured by nudge level (ctxpct-gentle/ctxpct-emergency in index.html);
// the thresholds come from the payload (server-sourced from the nudge levels), not hardcoded here.
function showChatStats(stats, conversationId) {
	const el = document.getElementById("chatstats");
	const shown = chatStatsText(stats);
	showEnforcementNotice(stats, conversationId);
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

// Locked-chat notice (TOOL-LOSS Card 4): visible while enforcement limits the chat to folding
// tools; Unlock asks the server to release the lock (owner reauth in the handler). Hidden on
// success; the next stats payload re-shows it if the chat re-locks.
function showEnforcementNotice(stats, conversationId) {
	const el = document.getElementById("enforcement-notice");
	const notice = enforcementNotice(stats);
	el.hidden = !notice;
	el.replaceChildren();
	if (!notice) return;
	el.append(document.createTextNode(notice.text + " "));
	const btn = document.createElement("button");
	btn.type = "button";
	btn.className = "btn";
	btn.textContent = "Unlock";
	btn.onclick = () => {
		btn.disabled = true;
		void wsRequester.request({ type: "enforcement.unlock", ...(Number.isSafeInteger(conversationId) && conversationId > 0 ? { chatId: conversationId } : {}) }).then(() => { el.hidden = true; }).catch(() => { btn.disabled = false; });
	};
	el.append(btn);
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
// Live unanswered questions with their option buttons, rebuilt by renderQuestions on every view, so the
// global 1-3 key handler below can answer the first unanswered card without re-reading the DOM.
// Browser notifications (BN): dedupe keys already notified this page session; forgotten when a key departs.
// Queued-message cards above the form: messages sent while a run is busy, until they join the transcript.
// Running-subagent lines above the composer: one indented line per parked delegate call in the open
// chat (server `subagents` on every view), like a forked chat indented under its parent in the
// sidebar but with the subagent indent icon (SUBAGENT_ICON, not the fork ↳). Empty (hidden)
// whenever no subagent is running.
// Child-chat banner above the transcript (Card 4E): shown by the open handler when the server
// reports this chat is a delegate child ({role,parentId} from the spawn), with a way back.
document.getElementById("subagentparent").onclick = () => {
	const msg = openSubagentMessage(appState.subagentParentId);
	if (msg) sendMsg(msg);
};
// Approval cards for github_push: one per waiting push. Nothing is pushed until Approve is clicked.
function renderPushes(pushes) {
	pushesEl.querySelectorAll(".push-card").forEach((el) => el.remove());
	for (const p of pushes ?? []) {
		if (decided.has(p.key)) continue;
		const card = document.createElement("div");
		card.className = "question push-card card-push needs-you";
		const tag = document.createElement("span");
		tag.className = "needs-you-tag";
		tag.textContent = "Needs you";
		card.appendChild(tag);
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
				renderPushes(appState.lastPushes);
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
				const targetId = n.chatId ?? chatId;
				if (targetId != null && String(targetId) !== String(appState.openId)) sendMsg({ type: "chat.open", conversationId: targetId });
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
	for (const k of attentionLiveKeys(appState.attentionById)) live.add(k); // QN1: background keys stay deduped too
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
	}), appState.openId);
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
const expandedQueuedTexts = new Set();
function renderQueued(queued) {
	queuedEl.querySelectorAll(".queued-card").forEach((el) => el.remove());
	for (const card of queuedCards(queued)) {
		const box = document.createElement("div");
		box.className = "question queued-card card-queued kind-you";
		const head = document.createElement("div");
		head.className = "question-hint";
		head.textContent = card.label;
		const queuedTag = document.createElement("span");
		queuedTag.className = "kind-tag";
		queuedTag.textContent = "Queued";
		const body = document.createElement("div");
		body.className = "queued-text";
		body.textContent = card.text;
		body.title = card.text;
		body.tabIndex = 0;
		body.setAttribute("role", "button");
		body.setAttribute("aria-expanded", String(expandedQueuedTexts.has(card.text)));
		if (expandedQueuedTexts.has(card.text)) body.classList.add("queued-expanded");
		const toggleQueued = () => { const on = body.classList.toggle("queued-expanded"); body.setAttribute("aria-expanded", String(on)); if (on) expandedQueuedTexts.add(card.text); else expandedQueuedTexts.delete(card.text); };
		body.onclick = toggleQueued;
		body.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggleQueued(); } });
		box.append(queuedTag, head, body);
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
	appState.liveQuestions = [];
	for (const q of questions ?? []) {
		const card = document.createElement("div");
		card.className = "question card-question needs-you";
		const qTag = document.createElement("span");
		qTag.className = "needs-you-tag";
		qTag.textContent = "Needs you";
		card.appendChild(qTag);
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
			for (const el of /** @type {NodeListOf<HTMLButtonElement | HTMLInputElement>} */ (card.querySelectorAll("button, input"))) el.disabled = true;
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
			for (const el of /** @type {NodeListOf<HTMLButtonElement | HTMLInputElement>} */ (card.querySelectorAll("button, input"))) el.disabled = true;
			note.textContent = "Sent.";
		} else {
			appState.liveQuestions.push({ question: q, optionButtons });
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
	if (target instanceof Element && (target.closest("input, textarea, select, [contenteditable]") || (/** @type {HTMLElement} */ (target)).isContentEditable)) return;
	const live = appState.liveQuestions.find((entry) => !answered.has(entry.question.key));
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
out.addEventListener("scroll", () => {
	if (appState.anchor) {
		const anchorEl = [.../** @type {NodeListOf<HTMLElement>} */ (out.querySelectorAll("[data-entry-id]"))].find((el) => String(el.dataset.entryId) === String(appState.anchor.entryId));
		if (!anchorEl || !anchorEl.offsetHeight) appState.anchor = null;
		else {
			const relTop = anchorEl.getBoundingClientRect().top - out.getBoundingClientRect().top + out.scrollTop;
			if (!anchorStillHeld({ scrollTop: out.scrollTop, anchorTop: relTop, maxTop: Math.max(0, out.scrollHeight - out.clientHeight) })) appState.anchor = null; // manual scroll away from the pinned send entry hands control back to follow
		}
	}
	appState.follow = followAfterScroll(appState.follow, { lastTop: appState.lastTop, scrollTop: out.scrollTop, clientHeight: out.clientHeight, scrollHeight: out.scrollHeight });
	appState.lastTop = out.scrollTop;
	maybeLoadEarlier();
});
// Layout changes fire no scroll event, so the follow flag would go stale: a taller window
// or a collapsed <details> can land the reader at the bottom without any scroll.
function refollowAfterLayout() {
	// Defer to after paint: the capture-phase toggle listener runs before the row's own
	// handler paints the expanded body, so a synchronous read measures the pre-toggle height.
	// SCROLL-UP-FIX reviewer MEDIUM: sync lastTop here too, so a layout-clamp scroll event landing
	// after this rAF is not misread as upward intent by the up-first follow rule.
	requestAnimationFrame(() => { if (appState.anchor) { appState.lastTop = out.scrollTop; return; } appState.follow = followAfterResize(appState.follow, { scrollTop: out.scrollTop, clientHeight: out.clientHeight, scrollHeight: out.scrollHeight }); appState.lastTop = out.scrollTop; });
}
window.addEventListener("resize", refollowAfterLayout);
out.addEventListener("toggle", refollowAfterLayout, true); // toggle does not bubble; capture sees details toggles in the transcript

// Load-earlier paging (PLAN LE2): near the top, fetch the page before the oldest
// held entry. The reply renders through onViewEarlierMessage (the HANDLERS arm);
// this request only owns the loading flag, cleared on reply, error, or timeout
// (wsRequester rejects then), and only for the chat the load started in — a
// late reply for a previous chat must not clear the new chat's load. A failed
// page simply retries on the next scroll near the top.
function maybeLoadEarlier() {
	const oldestId = viewPatchStore.oldestId();
	if (!shouldLoadEarlier({ scrollTop: out.scrollTop, hasEarlier: appState.hasEarlier, loading: appState.earlierLoading, oldestId })) return;
	const conversationId = appState.viewConvId;
	if (conversationId === null || conversationId === undefined) return;
	appState.earlierLoading = true;
	const requestId = makeRequestId();
	appState.earlierRequestId = requestId;
	const fetchGeneration = viewPatchStore.generation();
	appState.earlierGeneration = fetchGeneration;
	appState.earlierGens.set(requestId, fetchGeneration);
	while (appState.earlierGens.size > 16) { const oldest = appState.earlierGens.keys().next().value; if (oldest === undefined) break; appState.earlierGens.delete(oldest); }
	const clearLoading = () => { if (appState.earlierRequestId === requestId && appState.viewConvId === conversationId) { appState.earlierRequestId = null; appState.earlierLoading = false; } };
	void wsRequester.request({ type: "chat.earlier", conversationId, beforeEntryId: oldestId, requestId }).then(clearLoading, clearLoading);
}

// Owned here, above the WA-7 block that also writes it, so the box builders below can
// never hit the TDZ if a future synchronous caller renders during module evaluation.
let showFilterMode = "everything";

// Tool blocks the reader has expanded (or that Everything mode opened by default, OPEN-1),
// minus the ones the reader manually collapsed (closedTools). Keys are entry id and position,
// so the reader's choice stays open/closed when the transcript is rebuilt.
// Runs likewise. Keys are the first tool item key of the run, as for openTools.
// Incremental transcript blocks (public/block-cache.js): entry boxes and runs are reused across views
// while their signature is unchanged, so open details, focus, selection and listeners survive a re-render.

// One tool call or result: a one-line row that opens to the full text.
function renderToolRow(it) {
	const row = document.createElement("details");
	row.className = `tool ${it.cls} ${kindClass(it.kind)}`;
	const head = document.createElement("summary");
	const kind = document.createElement("span");
	kind.className = "tool-kind" + (it.kind === "subagent" ? " tool-kind-badge" : "");
	kind.textContent = it.label;
	const sum = document.createElement("span");
	sum.className = "tool-sum";
	sum.textContent = toolSummary(it.sum ?? it.text);
	const headParts = [kind, sum];
	if (it.kind === "error") {
		const errTag = document.createElement("span");
		errTag.className = "tool-error-tag";
		errTag.textContent = "Error";
		headParts.push(errTag);
	}
	if (it.kind === "subagent") {
		const role = it.delegate?.agent || (it.args && typeof it.args.agent === "string" ? it.args.agent : "");
		if (role) {
			const roleBadge = document.createElement("span");
			roleBadge.className = "tool-role-badge";
			roleBadge.textContent = role;
			headParts.push(roleBadge);
		}
	}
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
	const createdOpen = !closedTools.has(it.key) && (openTools.has(it.key) || boxesExpandedByDefault(showFilterMode));
	row.open = createdOpen;
	paint();
	// Assigning row.open queues one async toggle echo; swallow it while the state is
	// unchanged so a default-open is not recorded as a manual open (review LOW-1).
	let seeding = true;
	row.addEventListener("toggle", () => {
		if (seeding) { seeding = false; if (row.open === createdOpen) return; }
		if (row.open) { openTools.add(it.key); closedTools.delete(it.key); }
		else { openTools.delete(it.key); closedTools.add(it.key); }
		paint();
	});
	return row;
}

// One run: a summary line over the steps, each step keeping its full tool rows below.
// Expanded by default in Everything mode (OPEN-1), unless the reader collapsed it.
function renderRun(items) {
	const steps = pairSteps(items);
	const summary = summarizeRun(steps);
	const work = formatWorkSummary(summary);
	if (!work.label) return null;
	const run = document.createElement("details");
	run.className = "run kind-work";
	if (summary.errors > 0) run.classList.add("run-has-error");
	const runKey = items[0].key;
	const createdOpen = !closedRuns.has(runKey) && (runOpen.has(runKey) || boxesExpandedByDefault(showFilterMode));
	run.open = createdOpen;
	let seeding = true; // swallow the creation toggle echo, as in renderToolRow (review LOW-1)
	run.addEventListener("toggle", () => {
		if (seeding) { seeding = false; if (run.open === createdOpen) return; }
		if (run.open) { runOpen.add(runKey); closedRuns.delete(runKey); }
		else { runOpen.delete(runKey); closedRuns.add(runKey); }
	});
	const head = document.createElement("summary");
	head.className = "run-summary";
	const summaryText = document.createElement("span");
	summaryText.className = "run-text";
	const labelParts = work.label.split(" · ");
	const workHead = document.createElement("span");
	workHead.className = "run-work";
	workHead.textContent = labelParts.slice(0, 2).join(" · ");
	summaryText.appendChild(workHead);
	const talliesText = labelParts.slice(2).join(" · ");
	if (talliesText) {
		const talliesEl = document.createElement("span");
		talliesEl.className = "run-tallies";
		talliesEl.textContent = ` · ${talliesText}`;
		summaryText.appendChild(talliesEl);
	}
	head.appendChild(summaryText);
	if (summary.errors > 0) {
		const failed = document.createElement("span");
		failed.className = "run-failed";
		failed.textContent = `${summary.errors} failed`;
		head.appendChild(failed);
	}
	if (work.duration) {
		const duration = document.createElement("span");
		duration.className = "run-duration";
		duration.textContent = work.duration;
		head.appendChild(duration);
	}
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
		// Delegate/delegate_wait errors stay single-line too: no multi-line tail in the expanded steps (detail in the row body).
		if (!step.ok && step.result && step.result.tool !== "delegate" && step.result.tool !== "delegate_wait") {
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
	const row = document.createElement("div");
	row.className = "entry run-row kind-work" + (summary.errors > 0 ? " run-has-error" : "");
	appendKindIconBody(row, "work", run);
	return row;
}

// WA-7 show filter: mode per chat (localStorage, guarded in show-filter.js), applied as a
// class on #transcript; CSS hides kinds so switching never re-renders, but hiding rows can
// clamp scrollTop — refollowAfterLayout re-measures follow after paint so that clamp is not
// misread as scrolling up (VF2).
let showFilterChatId = null; // showFilterMode itself lives above renderToolRow (TDZ hardening, LOW-4)
function paintShowFilter() {
	out.classList.remove("show-everything", "show-conversation", "show-problems");
	out.classList.add(showFilterClass(showFilterMode));
	for (const btn of document.querySelectorAll("#showfilter [data-show]")) btn.setAttribute("aria-pressed", String(btn.getAttribute("data-show") === showFilterMode));
}
function applyShowFilter(chatId) {
	showFilterChatId = chatId;
	showFilterMode = readShowMode(localStorage, chatId);
	appState.workingDetailOpen = boxesExpandedByDefault(showFilterMode); // WORKMIN: stored mode default
	renderWorkingDetail();
	paintShowFilter();
}
function setShowFilter(mode) {
	showFilterMode = normalizeShowMode(mode);
	if (showFilterChatId !== null && showFilterChatId !== undefined) writeShowMode(localStorage, showFilterChatId, showFilterMode);
	appState.workingDetailOpen = boxesExpandedByDefault(showFilterMode); // WORKMIN: mode switch resets to the new mode default
	renderWorkingDetail();
	paintShowFilter();
	refollowAfterLayout();
	updateJumpHere();
}
for (const btn of document.querySelectorAll("#showfilter [data-show]")) btn.addEventListener("click", () => setShowFilter(btn.getAttribute("data-show")));

// WA-7 jump rail: rebuilt after every render from the ordered blocks actually shown.
let jumpSeq = 0;
let jumpRailBlocks = [];
let jumpRailDividers = [];
function jumpTargetFor(node) {
	if (!node.id) node.id = `jump-${++jumpSeq}`;
	return node.id;
}
function jumpToTick(tick) {
	if (tick.kind === "earlier") {
		out.scrollTop = 0;
		return;
	}
	if (tick.kind === "needsyou") {
		document.getElementById("dock")?.scrollIntoView({ block: "nearest" });
		return;
	}
	document.getElementById(tick.target)?.scrollIntoView({ block: "start" });
}
function renderJumpRail(orderedBlocks, dividerEls) {
	const rail = document.getElementById("jumbrail");
	if (!rail) return;
	jumpRailBlocks = orderedBlocks;
	jumpRailDividers = dividerEls;
	const dividerSet = new Set(dividerEls);
	const blocks = [];
	for (const node of orderedBlocks) {
		if (!(node instanceof Element)) continue;
		if (dividerSet.has(node)) blocks.push({ target: node.id, kind: "turn" });
		else if (node.querySelector?.(".fold-band")) blocks.push({ target: jumpTargetFor(node), kind: "fold" });
		else if (node.classList?.contains("kind-error") || node.querySelector?.(".kind-error")) blocks.push({ target: jumpTargetFor(node), kind: "error" });
	}
	const dock = document.getElementById("dock");
	const needsYou = Boolean(dock && !dock.hidden && dock.querySelector(".card-push,.card-question"));
	const ticks = jumpTicks(blocks, { hasEarlier: appState.hasEarlier, needsYou });
	const here = rail.querySelector("#jump-here") ?? document.createElement("span");
	here.className = "jump-here";
	here.id = "jump-here";
	const buttons = ticks.map((tick) => {
		const b = document.createElement("button");
		b.type = "button";
		b.className = tickClass(tick.kind);
		b.style.top = `${(tick.pos * 100).toFixed(2)}%`;
		b.setAttribute("aria-label", `Jump to ${tick.kind}${tick.kind === "earlier" ? " (load earlier)" : ""}`);
		b.addEventListener("click", () => jumpToTick(tick));
		return b;
	});
	rail.replaceChildren(here, ...buttons);
	rail.hidden = ticks.length === 0;
	updateJumpHere();
}
function updateJumpHere() {
	const here = document.getElementById("jump-here");
	if (!here) return;
	const max = out.scrollHeight - out.clientHeight;
	const frac = max > 0 ? out.scrollTop / max : 0;
	here.style.top = `${(frac * 100).toFixed(2)}%`;
}
out.addEventListener("scroll", updateJumpHere, { passive: true });
window.addEventListener("resize", updateJumpHere);

// WA-POLISH row shape, shared by the committed builder, the live block and the run wrapper
// (ALIGN-FIX): a .kind-icon span auto-placed in grid column 1 and exactly one .kind-body in
// column 2. One helper so the row shapes cannot drift again (LIVE-STREAM shipped without it).
function kindIconSpan(iconName) {
	const span = document.createElement("span");
	span.className = "kind-icon";
	span.setAttribute("aria-hidden", "true");
	span.innerHTML = kindIcon(iconName);
	return span;
}
function kindBodyWrap(...children) {
	const wrap = document.createElement("div");
	wrap.className = "kind-body";
	wrap.append(...children);
	return wrap;
}
function appendKindIconBody(row, iconName, ...bodyChildren) {
	row.append(kindIconSpan(iconName), kindBodyWrap(...bodyChildren));
}

// LIVE-STREAM (LS-3): the one live block after the last entry while a generation is writing.
// Thinking mirrors the committed thinking row (open details); reply text mirrors an interim
// Note headed "Writing…" through the same markdown renderer. The block is rebuilt per applied
// delta (server coalesces at 100 ms); hand-over is same-pass because the store's live value is
// already null (generation-end reset) or the next step's partial when the committed entry lands.
function buildLiveBlock(live) {
	const box = document.createElement("div");
	box.className = "entry live-entry";
	for (const b of liveBlocksOf(live)) {
		if (b.kind === "thinking") {
			const div = document.createElement("div");
			div.className = "thinking kind-thinking";
			const det = document.createElement("details");
			det.className = "thinking-row";
			det.open = true;
			const sum = document.createElement("summary");
			sum.textContent = b.redacted ? "Thinking (hidden by the provider)" : `Thinking · ${b.lines} line${b.lines === 1 ? "" : "s"}`;
			det.appendChild(sum);
			if (!b.redacted) {
				const pre = document.createElement("pre");
				pre.className = "thinking-body";
				pre.textContent = b.text;
				det.appendChild(pre);
			}
			appendKindIconBody(div, "thinking", det);
			box.appendChild(div);
		} else {
			const div = document.createElement("div");
			div.className = "assistant interim kind-note live-text";
			const role = document.createElement("div");
			role.className = "role";
			role.textContent = b.heading;
			const body = document.createElement("div");
			body.className = "md";
			body.innerHTML = renderMarkdown(b.text);
			enhanceCode(body);
			appendKindIconBody(div, "note", role, body);
			box.appendChild(div);
		}
	}
	return box;
}

function render(entries, conversationId, versions) {
	const top = out.scrollTop;
	if (conversationId !== undefined && conversationId !== null && conversationId !== appState.blockCacheConversationId) {
		blockCache.clear();
		appState.blockCacheConversationId = conversationId;
	}
	if (conversationId !== undefined && conversationId !== null && conversationId !== showFilterChatId) applyShowFilter(conversationId);
	// Arch E-followup: patch-store versions align 1:1 with entries; when aligned, block
	// signatures use id+version (entries are immutable, so a version pins the content)
	// instead of JSON-stringifying the rendered content items on every render.
	const useVersions = Array.isArray(versions) && versions.length === entries.length && versions.every((v) => Number.isInteger(v));
	const ordered = [];
	const usedKeys = new Set();
	let pending = [];
	let pendingVers = [];
	const flushRun = () => {
		if (!pending.length) return;
		const flushing = pending;
		const flushingVers = pendingVers;
		pending = [];
		pendingVers = [];
		const key = `run:${flushing[0].key}`;
		const sig = useVersions ? flushing.map((it, i) => `${it.key}@${flushingVers[i]}`).join(",") : blockSignature(flushing);
		const run = blockCache.get(key, sig, () => renderRun(flushing));
		if (run) {
			ordered.push(run);
			usedKeys.add(key);
		}
	};
	const lists = entries.map((e) => items(e));
	{ // SCROLL-ON-SEND: newest own-turn entry id, the send baseline for the next anchor
		const listById = new Map();
		entries.forEach((e2, i2) => { if (e2 && e2.id !== undefined && e2.id !== null) listById.set(String(e2.id), lists[i2]); });
		appState.lastOwnEntryId = pickAnchorEntryId(entries, (e2) => (listById.get(String(e2.id)) || []).some((it2) => startsTurn(it2)), null);
	}
	// WA-2 turn assignment: number own requests in the loaded window (startsTurn: user items
	// of kind you/spoken only, TURN-FIX); the number is unknown (null) while earlier history
	// exists beyond the window (appState.hasEarlier). Delivered subagent reports and steers
	// join the current turn instead of starting one, so they get no divider — and therefore
	// no pinned-bar text and no jump-rail turn tick, both driven only by dividerEls below.
	const turnOfEntry = new Map();
	{
		let turnNumber = appState.hasEarlier ? null : 0;
		let currentTurn = null;
		for (let i = 0; i < entries.length; i++) {
			const e = entries[i];
			const startingItem = lists[i].find((it) => startsTurn(it));
			if (e?.kind === "pi.user" && startingItem) {
				if (turnNumber !== null) turnNumber += 1;
				currentTurn = {
					number: turnNumber,
					firstLine: turnFirstLine(startingItem.text ?? ""),
					toolItems: [],
				};
				turnOfEntry.set(i, currentTurn);
			} else if (e?.kind === "pi.user" && lists[i].some((it) => it.cls === "user")) {
				// A subagent report or a steer inside the current turn: no new turn and no
				// divider. If the window opened before any own request, attach it to an
				// unnumbered turn (as the hasEarlier case) that is never entered in
				// turnOfEntry, so it renders no divider; its tool items still count toward
				// that turn while it is current.
				if (!currentTurn) currentTurn = { number: null, firstLine: "", toolItems: [] };
				for (const it of lists[i]) if (it.key) currentTurn.toolItems.push(it);
			} else if (currentTurn) {
				for (const it of lists[i]) if (it.key) currentTurn.toolItems.push(it);
			}
		}
		for (const turn of turnOfEntry.values()) turn.meta = summarizeTurn(turn.toolItems);
	}
	const dividerEls = [];
	for (let entryIndex = 0; entryIndex < entries.length; entryIndex++) {
		const e = entries[entryIndex];
		const ver = useVersions ? versions[entryIndex] : undefined;
		const list = lists[entryIndex];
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
				pendingVers.push(ver);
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
		// Copy buttons are built for every assistant item (cached boxes stay valid across toggles).
		const box = blockCache.get(entryKey, useVersions ? blockSignature({ id: e.id ?? null, ver, kind: e.kind ?? null, actions: showActions, endsWithTool: Boolean(list.at(-1).key) }) : blockSignature({ kind: e.kind ?? null, actions: showActions, endsWithTool: Boolean(list.at(-1).key), contentItems }), () => {
			// One box per entry, so the branch button can sit under the whole entry and show on hover.
			const box = document.createElement("div");
			box.dataset.entryId = e.id ?? null; box.className = "entry" + (e.kind === "pi.user" ? " entry-user" : "") + (list.at(-1).key ? " entry-tools" : "") + (contentItems.length === 1 && contentItems[0].cls === "pill" && contentItems[0].kind !== "fold" ? " entry-pill" : "");
			const copyButtons = [];
			for (const it of contentItems) {
				if (it.cls === "pill") {
					if (it.kind === "fold") {
						// WA-5: folds are dashed bands, not chips; the kind icon sits in the gutter outside the band (appendKindIconBody) like every other kind row, and the summary opens on demand.
						const band = document.createElement("div");
						band.className = `fold-band ${kindClass(it.kind)}`;
						const bandHead = document.createElement("span");
						bandHead.className = "fold-band-head";
						bandHead.textContent = it.pill.text?.head ?? String(it.pill.text ?? "");
						const bandParts = [bandHead];
						if (it.pill.text?.meta) {
							const bandMeta = document.createElement("span");
							bandMeta.className = "fold-band-meta";
							bandMeta.textContent = it.pill.text.meta;
							bandParts.push(bandMeta);
						}
						band.append(...bandParts);
						if (it.pill.detail) {
							const fold = document.createElement("details");
							fold.className = "fold-summary";
							fold.open = boxesExpandedByDefault(showFilterMode); // OPEN-1: fold summaries start expanded in Everything
							const foldHead = document.createElement("summary");
							foldHead.textContent = "Show summary";
							const foldDetail = document.createElement("pre");
							foldDetail.className = "fold-detail";
							foldDetail.textContent = it.pill.detail;
							fold.append(foldHead, foldDetail);
							band.appendChild(fold);
						}
						const row = document.createElement("div");
						row.className = `fold-row ${kindClass(it.kind)}`;
						appendKindIconBody(row, it.kind, band);
						box.appendChild(row);
					} else if (it.pill.detail) {
						const pill = document.createElement("details");
						pill.className = `event-pill pill-${it.pill.tone} ${kindClass(it.kind)}`;
						pill.open = boxesExpandedByDefault(showFilterMode); // OPEN-1: event pills start expanded in Everything
						const head = document.createElement("summary");
						head.className = "pill-text";
						const headIcon = document.createElement("span");
						headIcon.className = "kind-icon";
						headIcon.setAttribute("aria-hidden", "true");
						headIcon.innerHTML = kindIcon(it.kind);
						const headText = document.createElement("span");
						headText.textContent = it.pill.text;
						head.append(headIcon, headText);
						const detail = document.createElement("pre");
						detail.className = "pill-detail";
						detail.textContent = it.pill.detail;
						pill.append(head, detail);
						box.appendChild(pill);
					} else {
						const pill = document.createElement("div");
						pill.className = `pill pill-${it.pill.tone} ${kindClass(it.kind)}`;
						const pillIcon = document.createElement("span");
						pillIcon.className = "kind-icon";
						pillIcon.setAttribute("aria-hidden", "true");
						pillIcon.innerHTML = kindIcon(it.kind);
						const pillText = document.createElement("span");
						pillText.textContent = it.pill.text;
						pill.append(pillIcon, pillText);
						box.appendChild(pill);
					}
					continue;
				}
				const div = document.createElement("div");
				div.className = it.cls + (it.phase ? ` ${it.phase}` : "") + ` ${kindClass(it.kind)}`;
				if (it.cls === "assistant") {
					const role = document.createElement("div");
					role.className = "role";
					role.textContent = it.phase === "interim" ? "Note" : "Answer";
					const body = document.createElement("div");
					body.className = "md";
					body.innerHTML = renderMarkdown(it.text);
					enhanceCode(body);
					appendKindIconBody(div, it.kind, role, body);
					if (it.speak) copyButtons.push(copyButton(it.text));
				} else {
					if (it.cls === "thinking") {
						const det = document.createElement("details");
						det.className = "thinking-row";
						// Expanded by default (owner ask): entries are append-only, so a thinking
						// block lands whole when its model step commits — open shows it immediately
						// instead of hiding it behind a click. Show modes hide .kind-thinking
						// outside Everything; within a session a manual collapse persists on the
						// reused node (until a conversation switch clears the block cache).
						det.open = true;
						const sum = document.createElement("summary");
						sum.textContent = it.redacted ? it.label : `${it.label} · ${it.lines} line${it.lines === 1 ? "" : "s"}`;
						det.appendChild(sum);
						if (!it.redacted) {
							const pre = document.createElement("pre");
							pre.className = "thinking-body";
							pre.textContent = it.text;
							det.appendChild(pre);
						}
						appendKindIconBody(div, it.kind, det);
					} else if (it.kind === "subagent" && it.report) {
						const det = document.createElement("details");
						det.className = "subagent-report-row";
						det.open = boxesExpandedByDefault(showFilterMode); // OPEN-1: subagent reports start expanded in Everything
						div.setAttribute("data-report-status", it.report.status || "");
						const sum = document.createElement("summary");
						const lines = it.text.split("\n").length;
						const badge = document.createElement("span");
						badge.className = "subagent-report-badge";
						badge.textContent = it.report.agent || "subagent";
						const sumText = document.createElement("span");
						sumText.textContent = `${it.report.label} · ${lines} line${lines === 1 ? "" : "s"}`;
						sum.append(badge, sumText);
						det.appendChild(sum);
						const pre = document.createElement("pre");
						pre.className = "subagent-report-body";
						pre.textContent = it.text;
						det.appendChild(pre);
						const topRow = document.createElement("div");
						topRow.className = "subagent-report-top";
						topRow.appendChild(det);
						const openMsg = openSubagentMessage(it.report.conversationId);
						if (openMsg) {
							const openBtn = document.createElement("button");
							openBtn.type = "button";
							openBtn.className = "btn btn-sm btn-ghost tool-open-sub";
							openBtn.textContent = "Open subagent";
							openBtn.title = `Open the subagent's chat (chat ${it.report.conversationId}). Reopen this chat from the sidebar.`;
							openBtn.onclick = (ev) => {
								ev.preventDefault();
								ev.stopPropagation();
								sendMsg(openMsg);
							};
							topRow.appendChild(openBtn);
						}
						appendKindIconBody(div, it.kind, topRow);
					} else {
						if (it.cls === "user") {
							const msgLabel = document.createElement("div");
							msgLabel.className = "msg-label";
							const msgLabelText = document.createElement("span");
							msgLabelText.className = "msg-label-text";
							msgLabelText.textContent = it.kind === "steer" ? "You · steered mid-run" : "You";
							msgLabel.appendChild(msgLabelText);
							if (it.kind === "spoken") {
								const kindTag = document.createElement("span");
								kindTag.className = "kind-tag";
								kindTag.textContent = "Spoken";
								msgLabel.appendChild(kindTag);
							}
							const msgText = document.createElement("div");
							msgText.className = "msg-text";
							msgText.textContent = it.text;
							appendKindIconBody(div, it.kind, msgLabel, msgText);
						} else {
							const holder = document.createElement("div");
							holder.textContent = it.text ? `${it.label}: ${it.text}` : it.label;
							appendKindIconBody(div, it.kind, holder);
						}
					}
				}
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
				actions.append(...copyButtons, b);
				box.appendChild(actions);
			}
			return box;
		});
		if (box) {
			const turn = turnOfEntry.get(entryIndex);
			if (turn) {
				const turnKey = `turn:${e.id ?? entryIndex}`;
				const headText = formatTurnHead({ number: turn.number, ...turn.meta });
				const divider = blockCache.get(turnKey, useVersions ? `${turnKey}@${ver}:${headText}|${turn.firstLine}` : blockSignature({ headText, firstLine: turn.firstLine }), () => {
					const el = document.createElement("div");
					el.className = "turn-divider";
					el.id = `turn-${e.id ?? entryIndex}`;
					const [labelPart, ...metaParts] = headText.split(" · ");
					const labelEl = document.createElement("span");
					labelEl.className = "turn-divider-label";
					labelEl.textContent = labelPart;
					el.appendChild(labelEl);
					if (metaParts.length) {
						const metaEl = document.createElement("span");
						metaEl.className = "turn-divider-meta";
						metaEl.textContent = metaParts.join(" · ");
						el.appendChild(metaEl);
					}
					el.dataset.turnLabel = headText;
					el.dataset.firstLine = turn.firstLine;
					return el;
				});
				if (divider) {
					ordered.push(divider);
					usedKeys.add(turnKey);
					dividerEls.push(divider);
				}
			}
			ordered.push(box);
			usedKeys.add(entryKey);
		}
	}
	flushRun();
	const liveNow = viewPatchStore.conversationId === conversationId ? viewPatchStore.live() : null;
	if (liveNow && liveBlocksOf(liveNow).length > 0) {
		const liveKey = `live:${conversationId}:${liveNow.key}`;
		const liveEl = blockCache.get(liveKey, liveSignature(liveNow), () => buildLiveBlock(liveNow));
		if (liveEl) {
			ordered.push(liveEl);
			usedKeys.add(liveKey);
		}
	}
	// Reconcile the transcript with the ordered blocks in place (stale children dropped; blocks
	// already in position are NOT moved — moving a node collapses the text selection inside it,
	// which killed highlights on every agent action), and prune cached blocks no longer shown.
	reconcileChildren(out, ordered);
	blockCache.prune(usedKeys);
	observeTurnDividers(dividerEls);
	renderJumpRail(ordered, dividerEls);
	// Rebuilding the transcript clears it, so a reader who scrolled up gets their old position back (no smooth animation).
	// SCROLL-UP-FIX: the follow jump is instant too — a plain scrollTop assignment inherits the transcript's
	// CSS smooth scrolling, so every ~100ms live render restarted a downward animation that ate the reader's
	// upward scroll before it could register (and lastTop then read the mid-animation position).
	// SCROLL-ON-SEND: promote a pending anchor, pin the anchored entry to the top while
	// its reply fills below it, then hand back to follow-to-bottom past one viewport.
	if (appState.pendingAnchor && conversationId !== undefined && conversationId !== null && String(appState.pendingAnchor.conversationId) === String(conversationId)) {
		const listById2 = new Map();
		entries.forEach((e3, i3) => { if (e3 && e3.id !== undefined && e3.id !== null) listById2.set(String(e3.id), lists[i3]); });
		const anchorId = pickAnchorEntryId(entries, (e3) => (listById2.get(String(e3.id)) || []).some((it3) => startsTurn(it3)), appState.pendingAnchor.baselineId ?? null);
		if (anchorId !== null && anchorId !== undefined) { appState.anchor = { entryId: anchorId, conversationId }; appState.pendingAnchor = null; }
	}
	let anchoredTop = null;
	if (appState.anchor && conversationId !== undefined && conversationId !== null && String(appState.anchor.conversationId) === String(conversationId)) {
		const anchorEl = [.../** @type {NodeListOf<HTMLElement>} */ (out.querySelectorAll("[data-entry-id]"))].find((el) => String(el.dataset.entryId) === String(appState.anchor.entryId));
		if (!anchorEl) appState.anchor = null;
		else if (anchorEl.offsetHeight) { // SCROLL-ON-SEND review F5: a hidden anchor (show-filter) is kept, not dropped, so lifting the filter re-pins; the scroll listener still cancels it on any scroll event while hidden (manual or programmatic); follow-to-bottom is then the sane fallback (reviewer F5 note)
			const pos = { top: anchorEl.getBoundingClientRect().top - out.getBoundingClientRect().top + out.scrollTop, bottom: anchorEl.getBoundingClientRect().bottom - out.getBoundingClientRect().top + out.scrollTop };
			if (anchorRelease({ scrollHeight: out.scrollHeight, anchorBottom: pos.bottom, clientHeight: out.clientHeight })) { appState.anchor = null; appState.follow = true; }
			else { anchoredTop = anchorScrollTop(pos.top, Math.max(0, out.scrollHeight - out.clientHeight)); }
		}
	}
	if (anchoredTop !== null) { appState.follow = false; out.scrollTo({ top: anchoredTop, behavior: "instant" }); }
	else if (appState.follow) out.scrollTo({ top: out.scrollHeight, behavior: "instant" });
	else out.scrollTo({ top, behavior: "instant" });
	appState.lastTop = out.scrollTop;
}

// WA-2 pinned turn bar: an IntersectionObserver over the divider blocks (re-observed after
// every render/reconcile) picks the last divider at or above the transcript top; the bar
// shows that turn's head line and first user line. No per-frame scroll work.
let turnObserver = null;
function updateTurnBar(dividerEls) {
	const bar = document.getElementById("turnbar");
	if (!bar) return;
	const outRect = out.getBoundingClientRect();
	let currentDivider = null;
	for (const el of dividerEls) {
		if (el.getBoundingClientRect().top <= outRect.top + 24) currentDivider = el;
	}
	const head = document.getElementById("turnbar-head");
	const text = document.getElementById("turnbar-text");
	if (!currentDivider || !head || !text) {
		bar.hidden = true;
		return;
	}
	bar.hidden = false;
	head.textContent = currentDivider.dataset.turnLabel || "";
	text.textContent = currentDivider.dataset.firstLine || "";
}
function observeTurnDividers(dividerEls) {
	if (turnObserver) turnObserver.disconnect();
	turnObserver = null;
	if (!dividerEls.length) {
		updateTurnBar(dividerEls);
		return;
	}
	turnObserver = new IntersectionObserver(() => updateTurnBar(dividerEls), { root: out, threshold: [0, 0.5] });
	for (const el of dividerEls) turnObserver.observe(el);
	updateTurnBar(dividerEls);
}

// Folders the person has collapsed in the sidebar (kept in this browser only).
// Folders whose long chat list the person has expanded past the first few (also browser-only).
// Chats bar width: drag the border (or use arrow keys on it). Saved in this browser only.
function setChatWidth(px, save) {
	const w = clampChatWidth(px);
	chatsEl.style.width = `${w}px`;
	splitEl.setAttribute("aria-valuenow", String(w));
	if (save) {
		try { localStorage.setItem(CHAT_WIDTH_KEY, String(w)); } catch { /* storage may be blocked; width still applies */ }
	}
	return w;
}
setChatWidth(parseChatWidth(tryLocalGet(CHAT_WIDTH_KEY)), false);
// Chats rail (Phase 5): collapse the chats bar to a 56px initials rail. The 56px width bypasses
// clampChatWidth (setChatWidth) and is written only as the inline style + splitter aria value, so the
// saved expanded width in localStorage (CHAT_WIDTH_KEY, "chatsWidth") is never overwritten by railing;
// expanding restores it with save=false. The rail choice itself persists under RAIL_KEY in this browser.
function applyRail(on, save) {
	appState.railOn = on;
	document.body.classList.toggle("chats-rail", on);
	railBtn.setAttribute("aria-pressed", String(on));
	railBtn.setAttribute("aria-label", on ? "Expand chats bar" : "Collapse chats bar");
	railBtn.title = on ? "Expand chats bar" : "Collapse chats bar to a rail";
	if (on) {
		chatsEl.style.width = RAIL_WIDTH + "px";
		splitEl.setAttribute("aria-valuenow", String(RAIL_WIDTH));
	} else {
		setChatWidth(parseChatWidth(tryLocalGet(CHAT_WIDTH_KEY)), false);
	}
	if (save !== false) {
		try { localStorage.setItem(RAIL_KEY, on ? "1" : "0"); } catch { /* storage may be blocked; the rail still applies this session */ }
	}
	renderChats();
}
railBtn.onclick = () => applyRail(!appState.railOn);
railNew.onclick = () => applyRail(false);
splitEl.addEventListener("pointerdown", (e) => {
	if (appState.railOn) return;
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
	if (appState.railOn) return;
	if (phoneMq.matches) return;
	if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
	e.preventDefault();
	const dir = e.key === "ArrowLeft" ? -1 : 1;
	setChatWidth(chatsEl.getBoundingClientRect().width + dir * CHAT_WIDTH_STEP, true);
});

// Server-tracked working labels by chat id (SWI): rebuilt from every `chats` message and replaced by
// `chats-working` flips. Only rendering reads it; the browser never sets it from local guesses.
// QN1: per-chat pending questions/pushes from the server attention map (background chats included).
// Driven only by chats/chats-working messages; renders the blinking dot and fires notifications.
// Card 4D: per-chat last-run failure notices from the server failed map (chats rows / chats-working).
// Driven only by server messages; renders the red failed dot (precedence below working, above unread).
// QN2: the chat that was open at the previous attention update. A question that parked while its
// chat was still open is skipped then (open-chat path), so on the first update after the user
// switches away it must count as newly appeared for notifications, or it would never fire.
// QN6: signature of background pending keys already reported as "notifications blocked"
// (permission denied). Prevents the status line repeating on every attention update.
// QN7: same dedupe for the two remaining silent gates — Notification API unavailable on this
// origin, and a newly appeared background item suppressed by the session dedupe set.
// UNREAD1 (browser-local): chats whose run finished while another chat was open get a solid dot
// next to their name until opened. Persisted in this browser only; the working map stays server-pure.
try {
	const savedUnread = JSON.parse(tryLocalGet(unreadKey) ?? "{}");
	if (savedUnread && typeof savedUnread === "object" && !Array.isArray(savedUnread)) appState.unreadById = savedUnread;
} catch { appState.unreadById = {}; }
function saveUnread() { try { localStorage.setItem(unreadKey, JSON.stringify(appState.unreadById)); } catch { /* storage may be blocked; the dot still shows this session */ } }
// Browser-tab indicator (TAB): the tab title and favicon reflect the global working/attention maps
// (attention > working > idle), with the open chat's latest view as a replace-not-add overlay so it
// is never counted twice. BASE_TITLE was captured once at load; the title is only written here.
function updateTabIndicator() {
	// The server sends a chat's initial view BEFORE its open message, so the stored overlay is
	// tagged with its conversation id and only applied while it is still the open chat; before
	// that, the global maps (derived from the same live doc) carry the tab state.
	const overlayForOpen = appState.tabOpenConvId !== null && appState.openId !== null && String(appState.tabOpenConvId) === String(appState.openId);
	const state = tabActivityState({
		workingById: appState.workingById,
		attentionById: appState.attentionById,
		openId: appState.openId,
		openWorking: overlayForOpen ? appState.tabOpenWorking : undefined,
		openEntry: overlayForOpen ? appState.tabOpenEntry : undefined,
	});
	document.title = tabTitle(state, BASE_TITLE);
	if (!appState.tabIconEl) {
		appState.tabIconEl = document.querySelector('link[rel="icon"]');
		if (!appState.tabIconEl) {
			appState.tabIconEl = document.createElement("link");
			appState.tabIconEl.rel = "icon";
			appState.tabIconEl.type = "image/svg+xml";
			document.head.appendChild(appState.tabIconEl);
		}
	}
	const href = iconHref(state.kind);
	if (href !== appState.tabIconHref) {
		appState.tabIconHref = href;
		appState.tabIconEl.href = href;
	}
}
updateTabIndicator();
// Adopt a new working map: any chat that just stopped working and is not open becomes unread.
function noteWorkingMap(nextById) {
	const prevWorkingById = appState.workingById;
	const newlyUnread = unreadIdsFromWorkingFlip(prevWorkingById, nextById, appState.openId);
	for (const id of newlyUnread) appState.unreadById[id] = true;
	if (newlyUnread.length) saveUnread();
	// Browser notification on finish (owner request 2026-12-24): a working-to-idle flip in any
	// chat fires when the user is on another tab (or watching a different chat); gates live in
	// notify-view.js finishedNotifications.
	if (notifyBox.checked && "Notification" in window && Notification.permission === "granted") {
		const titles = {};
		const knownIds = [];
		for (const c of appState.lastChats ?? []) if (c && c.id != null) { titles[c.id] = c.title ?? ""; knownIds.push(c.id); }
		appState.finishedNotifySeq = (appState.finishedNotifySeq ?? (Date.now() % 100000000)) + 1; // time-seeded: tags stay unique across a reload inside the 60 s window
		fireNotifications(finishedNotifications(prevWorkingById, nextById ?? {}, {
			permission: Notification.permission,
			enabled: notifyBox.checked,
			hidden: document.hidden,
			focused: document.hasFocus(),
			openId: appState.openId,
			titles,
			knownIds,
			seq: appState.finishedNotifySeq,
		}));
	}
	appState.workingById = nextById ?? {};
	updateTabIndicator();
}
// Adopt a new failed map (Card 4D): server-pure, like the working/attention maps.
function noteFailedMap(nextById) {
	appState.failedById = nextById && typeof nextById === "object" && !Array.isArray(nextById) ? nextById : {};
}
// Adopt a new attention map: notify for newly pending items in background chats (QN1; the open chat
// is handled by notifyPending on its view stream), then let renderChats show the blinking dots.
function noteAttentionMap(next) {
	const prev = appState.attentionById;
	const wasOpenId = appState.attentionOpenId;
	appState.attentionOpenId = appState.openId;
	appState.attentionById = next && typeof next === "object" && !Array.isArray(next) ? next : {};
	updateTabIndicator();
	const live = liveKeys(appState.lastQuestions, appState.lastPushes);
	for (const k of attentionLiveKeys(appState.attentionById)) live.add(k);
	for (const k of [...notifiedKeys]) if (!live.has(k)) notifiedKeys.delete(k);
	if (!notifyBox.checked || !("Notification" in window) || Notification.permission !== "granted") {
		// QN7: no Notification API on this origin (non-secure context — a LAN-IP http origin is
		// not exempt the way localhost/127.0.0.1 are). The Allow bar cannot show either, so a
		// waiting background chat was completely silent. Report it, deduped like the QN6 denied case.
		if (!("Notification" in window)) {
			const unsupportedSig = backgroundPendingSignature(appState.attentionById, appState.openId);
			if (unsupportedSig && unsupportedSig !== appState.unsupportedNotifyStatusSig) {
				appState.unsupportedNotifyStatusSig = unsupportedSig;
				toast("Browser notifications are not available on this origin — a chat is waiting for you, but alerts cannot show. The Notification API needs a secure context (HTTPS, or localhost/127.0.0.1); open the app from one of those to get alerts.", "warn");
			}
			if (!unsupportedSig) appState.unsupportedNotifyStatusSig = "";
			return;
		}
		appState.unsupportedNotifyStatusSig = ""; // QN7: API present again, so a future gap reports afresh
		appState.dedupeNotifyStatusSig = ""; // QN7: blocked gates supersede the dedupe-suppressed report
		// QN3: a background chat is waiting but notifications would be blocked — surface the
		// permission request (the Allow click is the user gesture browsers require).
		// QN6: permission "denied" cannot be re-prompted and maybeShowNotifyBar correctly hides
		// the Allow bar for it — but then nothing said anything at all. Report it in the status
		// line instead, deduped by the pending-keys signature so every attention update does
		// not repeat the same message.
		const deniedSig = "Notification" in window && Notification.permission === "denied" ? notifyDeniedPendingSignature(appState.attentionById, appState.openId) : "";
		if (deniedSig) {
			if (deniedSig !== appState.deniedNotifyStatusSig) {
				appState.deniedNotifyStatusSig = deniedSig;
				toast("Browser notifications are blocked for this site — a chat is waiting for you, but alerts cannot show. Allow notifications in your browser's site settings for this origin, then they will work here.", "warn");
			}
			return;
		}
		appState.deniedNotifyStatusSig = "";
		const hasBackgroundPending = Object.entries(appState.attentionById).some(([id, entry]) => String(id) !== String(appState.openId) && ((entry?.questions?.length ?? 0) > 0 || (entry?.pushes?.length ?? 0) > 0));
		if (hasBackgroundPending) maybeShowNotifyBar();
		return;
	}
	appState.deniedNotifyStatusSig = ""; // QN6: no longer blocked, so a future denial reports afresh
	appState.unsupportedNotifyStatusSig = ""; // QN7: API present, so a future gap reports afresh
	// QN7: snapshot BEFORE firing — keys this pass fires are added to notifiedKeys below and
	// must not count as suppressed. A newly appeared background item already in the session
	// dedupe set (attempted earlier, possibly dropped by the OS with no onerror) is skipped
	// silently forever; say so once per signature instead (QN5 suspect 1).
	const suppressedSig = notifySuppressedByDedupeSignature({ attention: appState.attentionById, prev, wasOpenId, openId: appState.openId, alreadyNotified: notifiedKeys });
	for (const [id, entry] of Object.entries(appState.attentionById)) {
		if (String(id) === String(appState.openId)) continue; // the open chat's card + notifyPending cover it
		const known = appState.lastChats.find((c) => String(c.id) === id);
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
	if (suppressedSig && suppressedSig !== appState.dedupeNotifyStatusSig) {
		appState.dedupeNotifyStatusSig = suppressedSig;
		toast("A chat is waiting for you, but its notification was already attempted this session, so no new alert was sent — open that chat to answer it. If no alert appeared earlier, your browser/OS may have suppressed it.", "warn");
	}
	if (!suppressedSig) appState.dedupeNotifyStatusSig = "";
}
// Chats without a real folder sit in server folders named chat-<digits>; label those groups "Unfiled" in the sidebar (display only).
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
function renderChats(chats, granted, pinned, chatOrder) {
	if (chats) appState.lastChats = chats;
	if (granted) appState.lastGranted = granted;
	if (pinned) appState.lastPinned = pinned;
	if (chatOrder) appState.lastChatOrder = chatOrder;
	// The rebuild below destroys the focused row (server re-renders land while the person is
	// tabbing through the list): remember the focused row's stable data-focus-key and restore
	// focus to its rebuilt twin at the end, so keyboard navigation survives a re-render.
	const activeEl = document.activeElement;
	const restoreFocusKey = activeEl instanceof HTMLElement && chatList.contains(activeEl) ? activeEl.dataset.focusKey ?? null : null;
	const restoreListFocus = () => {
		if (restoreFocusKey === null) return;
		for (const el of chatList.querySelectorAll("[data-focus-key]")) {
			const candidate = /** @type {HTMLElement} */ (el);
			if (candidate.dataset.focusKey === restoreFocusKey) { candidate.focus(); return; }
		}
	};
	chatList.textContent = "";
	const groups = orderFolderGroups(groupByFolder(appState.lastChats, appState.mainChatId, appState.lastChatOrder), appState.lastPinned);
	appState.lastGroups = groups;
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
	if (appState.railOn && !phoneMq.matches) {
		// Rail (Phase 5): a flat list of initials buttons in group order — collapse, preview and any
		// search query are ignored here (the query stays in the hidden search box and applies again on expand).
		for (const group of groups) {
			for (const pair of group.chats) {
				const btn = document.createElement("button");
				btn.type = "button";
				btn.className = "rail-chat" + (pair[0].id === appState.openId ? " active" : "");
				btn.dataset.focusKey = "chat:" + pair[0].id;
				btn.textContent = chatInitials(pair[0].title);
				btn.title = pair[0].title;
				btn.setAttribute("aria-label", pair[0].title);
				btn.onclick = () => { closeChatsDrawer(false); sendMsg({ type: "chat.open", conversationId: pair[0].id }); };
				// Same marker precedence as a normal row: attention, then working, then failed, then unread.
				const att = attentionLabelFor(appState.attentionById, pair[0].id);
				if (att) {
					const dot = document.createElement("span");
					dot.className = "chat-attention-dot";
					dot.title = att;
					dot.setAttribute("aria-hidden", "true");
					btn.setAttribute("aria-label", pair[0].title + ", " + att);
					btn.appendChild(dot);
				} else if (workingLabelFor(appState.workingById, pair[0].id)) {
					const wl = workingLabelFor(appState.workingById, pair[0].id);
					const dot = document.createElement("span");
					dot.className = "chat-working-dot";
					dot.title = wl;
					dot.setAttribute("aria-hidden", "true");
					btn.setAttribute("aria-label", pair[0].title + ", " + wl);
					btn.appendChild(dot);
				} else if (failedLabelFor(appState.failedById, pair[0].id)) {
					const dot = document.createElement("span");
					dot.className = "chat-failed-dot";
					dot.title = "Last run failed \u2014 open this chat for details";
					dot.setAttribute("aria-hidden", "true");
					btn.setAttribute("aria-label", pair[0].title + ", " + "Last run failed \u2014 open this chat for details");
					btn.appendChild(dot);
				} else if (appState.unreadById[String(pair[0].id)] && pair[0].id !== appState.openId) {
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
		restoreListFocus();
		return;
	}
	const query = chatSearch.value.trim();
	const searching = query !== "";
	const displayGroups = searching ? filterSidebarGroups(groups, query) : groups;
	const sections = sidebarSections(displayGroups, appState.lastPinned);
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
			const isCollapsed = hasFolder && !searching && appState.collapsed.has(group.folder);
			// Which rows this group will actually render.
			const groupVisible = isCollapsed ? { pairs: [], hidden: group.chats.length } : visibleChatPairs(group.chats, appState.openId, searching || appState.expanded.has(group.folder));
			// Folder header gets ONE indicator PER affected chat next to the folder name
			// (FOLDER-ACTIVITY, owner 2026-12-24), but only when the folder is collapsed: a
			// spinning ring for each working chat, a blinking dot for each chat waiting on
			// the user (per-chat attention wins over working for the same chat; expanded
			// folders already show each chat's own row marker).
			const activityChats = folderActivityChats(group.chats, appState.workingById, appState.attentionById, appState.unreadById);
			if (hasFolder) {
				const row = document.createElement("div");
				row.className = "folder-row";
				const pinIndex = appState.lastPinned.indexOf(group.folder);
				const isPinned = pinIndex >= 0;
				// Unfiled groups sit in a reserved chat-<id> folder: the server refuses folder
				// settings/rename/delete for it, so the row must not offer those dead ends.
				const isUnfiled = /^chat-\d+$/.test(group.folder);
				if (isPinned) row.classList.add("pinned");
				const h = document.createElement("button");
				h.type = "button";
				h.className = "folder";
				h.dataset.focusKey = "folder:" + group.folder;
				h.setAttribute("aria-expanded", String(!isCollapsed));
				const fname = document.createElement("span");
				fname.className = "chat-title";
				fname.textContent = (isCollapsed ? "▸ " : "▾ ") + (folderLabelText(group.folder) ?? "");
				h.append(fname);
				if (isCollapsed && activityChats.length) {
					for (const activity of activityChats) {
						const dot = document.createElement("span");
						dot.className = activity.kind === "attention" ? "folder-attention-dot" : activity.kind === "working" ? "folder-working-spinner" : "folder-unread-dot";
						dot.title = (activity.chat.title || "Chat") + " \u2014 " + activity.label;
						dot.setAttribute("aria-hidden", "true");
						h.append(dot);
					}
					const label = activityChats.map((activity) => (activity.chat.title || "Chat") + " \u2014 " + activity.label).join("; ");
					h.setAttribute("aria-label", (folderLabelText(group.folder) ?? "") + ", " + label);
				}
				h.title = "/workspace/" + group.folder + " · " + group.chats.length + " chat(s)";
				h.onclick = () => {
					if (searching) return; // during a search every group renders expanded; toggling collapse now would invisibly change the persisted set
					if (appState.collapsed.has(group.folder)) appState.collapsed.delete(group.folder);
					else appState.collapsed.add(group.folder);
					tryLocalSet(collapsedKey, JSON.stringify([...appState.collapsed]));
					renderChats();
				};
				// New chat is a plus row button again (restored 2026-12-19 at the user's request,
				// out of the Folder actions menu). It is always visible beside the Folder actions
				// button (shared .folder-plus sizing), not hover-hidden like the pre-2026-12-18 row
				// icons. There is no gear row button (removed 2026-12-18): Folder settings lives in
				// the menu. Pin/Unpin used to be a row button here (restored 2026-12-11); it moved
				// into the Folder actions menu below on 2026-12-18 at the user's request.
				const plus = document.createElement("button");
				plus.type = "button";
				plus.className = "folder-plus";
				plus.dataset.focusKey = "plus:" + group.folder;
				plus.append(iconSvg("plus"));
				plus.title = "New chat in /workspace/" + group.folder;
				plus.setAttribute("aria-label", "New chat in " + group.folder);
				plus.onclick = () => { closeChatsDrawer(false); sendMsg({ type: "chat.new", folder: group.folder }); };
				// Folder actions menu (Card 4C; row gear/pin buttons removed 2026-12-18): settings
				// and pin/unpin, plus the rename/delete prompts from the Folders panel.
				const moreWrap = document.createElement("span");
				moreWrap.className = "folder-morewrap";
				const more = document.createElement("button");
				more.type = "button";
				more.className = "folder-plus folder-more";
				more.dataset.focusKey = "more:" + group.folder;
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
					// Escape owns this menu only: stop it here so the document-level handlers do not
					// also close the chats drawer / chat panel behind the menu on the same keypress.
					if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeOpenFolderMenu(true); return; }
					// Tab out: close and return focus to the ⋯ trigger first, so the default Tab
					// move continues from the trigger instead of dropping focus to <body>.
					if (e.key === "Tab") { closeOpenFolderMenu(true); return; }
					const items = [.../** @type {NodeListOf<HTMLElement>} */ (folderMenu.querySelectorAll(".folder-menu-item"))];
					if (!items.length) return;
					const current = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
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
					if (opening) (/** @type {HTMLElement | null} */ (folderMenu.querySelector(".folder-menu-item")))?.focus();
				};
				more.addEventListener("keydown", (e) => {
					if (e.key === "ArrowDown" && folderMenu.hidden) { e.preventDefault(); more.click(); }
				});
				const folderMenuItem = (label, onclick) => {
					const item = document.createElement("button");
					item.type = "button";
					item.className = "folder-menu-item";
					item.textContent = label;
					item.setAttribute("role", "menuitem");
					item.dataset.focusKey = "more:" + group.folder; // a re-render closes the menu; focus returns to its trigger
					item.onclick = () => { closeOpenFolderMenu(false); onclick(); };
					folderMenu.appendChild(item);
					return item;
				};
				if (!isUnfiled) folderMenuItem("Folder settings", () => openWorkspace(group.folder));
				folderMenuItem("Browse files\u2026", () => openFolderFiles(group.folder, isUnfiled ? ffChatIdOf(group.chats[0]) : null));
				// Pin/Unpin (moved off the row 2026-12-18; the pin button was restored 2026-12-11 and
				// the up/down arrows removed 2026-12-12 at the user's request - dragging reorders the
				// pinned list, and the server still accepts the old move message for old pages).
				// The flipping label carries the pinned state (no aria-pressed: invalid on role=menuitem).
				folderMenuItem(isPinned ? "Unpin folder from top" : "Pin folder to top", () => sendMsg({ type: "folder.pin", folder: group.folder, pinned: !isPinned }));
				if (!isUnfiled) folderMenuItem("Rename folder\u2026", async () => {
					const typed = await confirmAction({ title: "Rename folder?", body: "The folder is renamed on disk; its chats and settings follow it.", confirmLabel: "Rename", inputLabel: "Folder name", initial: group.folder });
					if (typed === null) return;
					const newFolder = typed.trim();
					if (!newFolder || newFolder === group.folder) return;
					sendMsg({ type: "folder.rename", folder: group.folder, newFolder });
				});
				if (!isUnfiled) folderMenuItem("Delete folder\u2026", async () => {
					if (!(await confirmAction({ title: `Delete folder "${group.folder}"?`, body: "The folder and its files are deleted permanently. Its chats are hidden; their history is kept on the server.", confirmLabel: "Delete folder", danger: true, typeToConfirm: group.folder, inputLabel: `Type ${group.folder} to confirm` }))) return;
					sendMsg({ type: "folder.delete", folder: group.folder });
				});
				moreWrap.append(more, folderMenu);
				row.append(h, plus, moreWrap);
				// Drag the row itself to reorder folders. The drop computes the full visible folder order and sends it once.
				row.draggable = !searching; // a search shows a filtered subset; reordering from it would compute over hidden folders
				row.title = "/workspace/" + group.folder + " \u00b7 drag to reorder, or pin it to the top from Folder actions";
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
				row.addEventListener("dragleave", (e) => {
					if (e.relatedTarget instanceof Node && row.contains(e.relatedTarget)) return; // still over a child of this row
					row.classList.remove("drop-target");
				});
				row.addEventListener("drop", (e) => {
					e.preventDefault();
					const dragged = e.dataTransfer.getData("text/plain");
					row.classList.remove("drop-target");
					if (!dragged || dragged === group.folder || dragged.startsWith("chat:")) return; // a chat drag (chat:<id>) is not a folder name
					const all = groups.filter((g) => g.folder !== "").map((g) => g.folder);
					const visible = all.filter((f) => f !== dragged);
					// Land before the target when dragging up, after it when dragging down.
					visible.splice(visible.indexOf(group.folder) + (all.indexOf(dragged) < all.indexOf(group.folder) ? 1 : 0), 0, dragged);
					// Keep pin membership coherent with the Folder-actions pin item: a drop saves the pinned folders (plus the
					// dragged one, pinned at its dropped rank) in their new order — not every folder, which would
					// silently pin all of them and wipe the curated subset. If every folder is already pinned
					// (an older full drag order), this is still the whole visible order.
					const order = visible.filter((f) => f === dragged || appState.lastPinned.includes(f));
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
				b.className = "chat" + (child ? " child" : "") + (c.id === appState.openId ? " active" : "") + (hasFolder ? " in-folder" : "") + (c.id === appState.mainChatId ? " chat-main" : "");
				b.dataset.focusKey = "chat:" + c.id;
				const name = document.createElement("span");
				name.className = "chat-title";
				name.textContent = (child ? "↳ " : "") + c.title;
				b.append(name);
				const att = attentionLabelFor(appState.attentionById, c.id);
				if (att) {
					// A waiting chat blinks even when it is the open (focused) one: attention takes
					// precedence over the working spinner below it (user request 2026-12-10).
					const dot = document.createElement("span");
					dot.className = "chat-attention-dot";
					dot.title = att;
					dot.setAttribute("aria-hidden", "true");
					b.setAttribute("aria-label", c.title + ", " + att);
					b.append(dot);
				} else if (workingLabelFor(appState.workingById, c.id)) {
					const wl = workingLabelFor(appState.workingById, c.id);
					const dot = document.createElement("span");
					dot.className = "chat-working-dot";
					dot.title = wl;
					dot.setAttribute("aria-hidden", "true");
					b.setAttribute("aria-label", c.title + ", " + wl);
					b.append(dot);
				} else if (failedLabelFor(appState.failedById, c.id)) {
					const dot = document.createElement("span");
					dot.className = "chat-failed-dot";
					dot.title = "Last run failed \u2014 open this chat for details";
					dot.setAttribute("aria-hidden", "true");
					b.setAttribute("aria-label", c.title + ", " + "Last run failed \u2014 open this chat for details");
					b.append(dot);
				} else if (appState.unreadById[String(c.id)] && c.id !== appState.openId) {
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
				if (c.id !== appState.mainChatId) {
					const del = document.createElement("button");
					del.type = "button";
					del.className = "chat-del";
					del.dataset.focusKey = "delchat:" + c.id;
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
				// Drag the row itself to reorder chats within this folder (PLAN CHAT-REORDER), mirroring the
				// folder drag above: the drop computes the folder's full root order and sends it once. Root
				// rows only (forks follow their parent), never the main chat (it always sorts last), and not
				// while searching (a filtered subset would compute over hidden chats). The payload is
				// namespaced "chat:<id>" so the folder drop handler above ignores it.
				if (!child && c.id !== appState.mainChatId) {
					row.draggable = !searching;
					row.addEventListener("dragstart", (e) => {
						if (e.target instanceof Element && e.target.closest(".chat-del")) { e.preventDefault(); return; }
						e.dataTransfer.setData("text/plain", "chat:" + c.id);
						e.dataTransfer.effectAllowed = "move";
						row.classList.add("dragging");
					});
					row.addEventListener("dragend", () => {
						row.classList.remove("dragging");
						document.querySelectorAll(".chat-row.drop-target").forEach((r) => r.classList.remove("drop-target"));
					});
					row.addEventListener("dragover", (e) => {
						if (searching) return;
						e.preventDefault();
						e.dataTransfer.dropEffect = "move";
						row.classList.add("drop-target");
					});
					row.addEventListener("dragleave", (e) => {
						if (e.relatedTarget instanceof Node && row.contains(e.relatedTarget)) return;
						row.classList.remove("drop-target");
					});
					row.addEventListener("drop", (e) => {
						e.preventDefault();
						row.classList.remove("drop-target");
						if (searching) return;
						const dragged = e.dataTransfer.getData("text/plain");
						if (!dragged.startsWith("chat:")) return;
						const draggedId = Number(dragged.slice("chat:".length));
						if (!Number.isInteger(draggedId) || draggedId === c.id) return;
						const rootIds = group.chats.filter(([x, isChild]) => !isChild && x.id !== appState.mainChatId).map(([x]) => x.id);
						if (!rootIds.includes(draggedId) || !rootIds.includes(c.id)) return;
						const order = rootIds.filter((id) => id !== draggedId);
						order.splice(order.indexOf(c.id) + (rootIds.indexOf(draggedId) < rootIds.indexOf(c.id) ? 1 : 0), 0, draggedId);
						sendMsg({ type: "chat.order", folder: group.folder, chats: order });
					});
				}
				chatList.appendChild(row);
			}
			// Long lists hide their excess behind a show-more / show-fewer button.
			const isExpanded = appState.expanded.has(group.folder);
			if (!searching && (hidden > 0 || (isExpanded && group.chats.length > CHAT_PREVIEW_COUNT))) {
				const more = document.createElement("button");
				more.type = "button";
				more.className = "chat-more";
				more.dataset.focusKey = "showmore:" + group.folder;
				more.textContent = hidden > 0 ? `Show ${hidden} more` : "Show fewer";
				more.setAttribute("aria-expanded", String(isExpanded));
				more.onclick = () => {
					if (appState.expanded.has(group.folder)) appState.expanded.delete(group.folder);
					else appState.expanded.add(group.folder);
					tryLocalSet(expandedKey, JSON.stringify([...appState.expanded]));
					renderChats();
				};
				chatList.appendChild(more);
			}
		}
	}
	restoreListFocus();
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
		if (chatSearch.value.trim() === "") return; // no query: Enter must not open the first chat overall
		const currentGroups = orderFolderGroups(groupByFolder(appState.lastChats, appState.mainChatId, appState.lastChatOrder), appState.lastPinned);
		const id = firstMatchId(filterSidebarGroups(currentGroups, chatSearch.value.trim()));
		if (id !== null) {
			e.preventDefault();
			closeChatsDrawer(false);
			sendMsg({ type: "chat.open", conversationId: id });
		}
	}
});

document.getElementById("workingtext").addEventListener("click", () => {
	const button = /** @type {HTMLButtonElement} */ (document.getElementById("workingtext"));
	if (button.disabled) return;
	appState.workingDetailOpen = !appState.workingDetailOpen;
	renderWorkingDetail();
});

// Debug render metrics (Arch A): browser-local only (localStorage "pdw.debug", like
// "pdw.notify" below). When on, the About panel shows aggregate render() timings.
function updateDebugMetricsReadout() {
	if (!debugMetricsOut) return;
	debugMetricsOut.hidden = !appState.debugMetricsOn;
	if (!appState.debugMetricsOn) return;
	const avg = renderMetrics.count ? renderMetrics.sum / renderMetrics.count : 0;
	debugMetricsOut.textContent = "render avg " + avg.toFixed(1) + "ms max " + renderMetrics.max.toFixed(1) + "ms n=" + renderMetrics.count + " entries=" + renderMetrics.lastEntries;
}
if (debugMetricsBox) {
	appState.debugMetricsOn = tryLocalGet("pdw.debug") === "1";
	debugMetricsBox.checked = appState.debugMetricsOn;
	debugMetricsBox.onchange = () => {
		appState.debugMetricsOn = debugMetricsBox.checked;
		tryLocalSet("pdw.debug", debugMetricsBox.checked ? "1" : "0");
		updateDebugMetricsReadout();
	};
}
updateDebugMetricsReadout();

// Incoming dispatch (PR7-5): per-type handlers extracted verbatim from the former if/else chain
// (same order below). handleMessage first runs the state-guarded result/error cascade (those
// arms are discriminated by appState flags, not by type, so they stay a cascade in the original
// order), then the HANDLERS table by msg.type; an unguarded result/error falls to the generic arm.
function requestViewResync() {
	// Ask for a full resync, throttled to 1/s: one lost reply must not freeze the chat
	// in-session, but a broken resync path must not spin full builds either (E2 review).
	const now = performance.now();
	if (now - appState.lastViewResyncAt > 1000) {
		appState.lastViewResyncAt = now;
		sendMsg({ type: "chat.resync" });
	}
}
function onViewMessage(msg) {
	const switchingToFull = msg.conversationId !== appState.viewConvId;
	if (switchingToFull) { appState.viewConvId = msg.conversationId; resetWorkingTimer(); }
	// Reviewer M1 (load-earlier race): a full view rebaselines the store, so
	// any in-flight earlier page is stale: it is judged by its own fetch
	// generation in onViewEarlierMessage; only a conversation switch frees
	// the slot here, so a same-chat page still discard-retries on arrival.
	if (switchingToFull) { appState.earlierRequestId = null; appState.earlierLoading = false; }
	if (switchingToFull) { appState.anchor = null; appState.pendingAnchor = null; if (workingText(msg.working)) appState.pendingAnchor = { conversationId: msg.conversationId, baselineId: null }; appState.follow = true; } // SCROLL-ON-SEND: opening a working chat anchors its latest own turn (the pin overrides follow on promotion); otherwise land at the newest message (review F4)
	const wasLoadingEarlier = appState.earlierRequestId !== null;
	// Arch E2: a full view rebaselines the patch store at msg.seq; renders use the store's
	// reconstructed entries (deep-equal to msg.view.entries).
	const applied = viewPatchStore.applyFull(msg.conversationId, msg.seq, msg.view.entries, msg.live ?? null);
	if (applied.gap) requestViewResync(); // malformed full: store kept last-good entries; ask the server for a fresh full
	// PLAN LE2: a wholesale rebaseline clears any held-earlier segment, and the
	// window's `before` cursor (entry just before the window, absent only at the
	// transcript start) says whether earlier pages remain to fetch.
	appState.hasEarlier = msg.view?.before !== undefined && msg.view?.before !== null;
	renderViewEntries(applied.entries, msg.conversationId, applied.versions);
	applyViewFields(msg, applied.entries);
	// SCROLL-HISTORY-FIX: a reader parked near the top gets no scroll events from
	// wheeling up, so a full view that (re)baselined hasEarlier must re-trigger
	// the load itself — unless a page was already in flight (wasLoadingEarlier):
	// overwriting earlierGeneration here would defeat the M1 guard when that
	// in-flight reply lands; its handler re-triggers after the discard.
	if (!wasLoadingEarlier) maybeLoadEarlier();
}
function renderViewEntries(entries, conversationId, versions) {
	const renderStartedAt = performance.now();
	render(entries, conversationId, versions);
	const renderMs = performance.now() - renderStartedAt;
	renderMetrics.count += 1;
	renderMetrics.sum += renderMs;
	if (renderMs > renderMetrics.max) renderMetrics.max = renderMs;
	renderMetrics.lastEntries = entries?.length ?? 0;
	if (appState.debugMetricsOn) updateDebugMetricsReadout();
}
// Arch E2: settings fields ride view patches only when changed since the last broadcast, so
// the fan-out reads them from this merged last-known ledger (a full view overwrites every
// field). Direct *-result replies still update their panels immediately.
function mergeViewSettings(msg) {
	const merged = appState.viewSettings;
	for (const field of ["review", "keepGoing", "billionContext", "delegates", "internet", "thinking", "model"]) {
		if (msg[field] !== undefined) merged[field] = msg[field];
	}
	return merged;
}
function applyViewFields(msg, entries) {
	showNotice(msg.notice, "failure", msg.conversationId);
	showWorking(msg.working);
	showWorkingDetail(msg.workingDetail, !!workingText(msg.working));
	const settings = mergeViewSettings(msg);
	showReview(settings.review);
	showKeepGoing(settings.keepGoing);
	showBillionContext(settings.billionContext);
	showDelegates(settings.delegates);
	showThinking(settings.thinking, settings.model);
	showChatModel(settings.model);
	showModelChip(settings.model, settings.thinking);
	showChatStats(msg.stats, msg.conversationId);
	showContextRing(msg.stats);
	renderUsage(msg.stats);
	// Footer Branch (Phase 4 D10): track the last entry the per-entry Branch button is offered on
	// (the same guard as in render() below) so the footer forks up to and including it.
	appState.lastBranchEntryId = null;
	for (let i = (entries?.length ?? 0) - 1; i >= 0; i--) {
		const e = entries[i];
		if ((e.kind === "pi.user" || e.kind === "pi.assistant") && Array.isArray(e.model) && e.model.length) { appState.lastBranchEntryId = e.id; break; }
	}
	branchBtn.disabled = appState.lastBranchEntryId === null;
	maybeReadAloud(entries);
	notifyPending(appState.lastQuestions, appState.lastPushes, msg.questions ?? [], msg.pushes ?? []);
	appState.lastQuestions = msg.questions ?? [];
	renderQuestions(appState.lastQuestions);
	appState.lastPushes = msg.pushes ?? [];
	renderPushes(appState.lastPushes);
	appState.tabOpenConvId = msg.conversationId;
	appState.tabOpenWorking = msg.working ?? null;
	appState.tabOpenEntry = { questions: appState.lastQuestions, pushes: appState.lastPushes };
	updateTabIndicator();
	appState.lastQueued = msg.queued ?? [];
	renderQueued(appState.lastQueued);
	renderSubagents(msg.subagents ?? [], msg.delegateCounts);
	renderDock(appState.lastQuestions, appState.lastPushes, appState.lastQueued, msg.subagents ?? []);
	renderJumpRail(jumpRailBlocks, jumpRailDividers);
}
function onViewPatchMessage(msg) {
	const applied = viewPatchStore.applyPatch(msg);
	if (applied.gap) {
		// Ask for a full resync, throttled to 1/s: one lost reply must not freeze the chat
		// in-session, but a broken resync path must not spin full builds either (E2 review).
		requestViewResync();
		return;
	}
	const switchingConversation = msg.conversationId !== appState.viewConvId;
	if (msg.conversationId !== appState.viewConvId) { appState.viewConvId = msg.conversationId; resetWorkingTimer(); }
	if (switchingConversation) { appState.earlierRequestId = null; appState.earlierLoading = false; }
	if (switchingConversation) { appState.anchor = null; appState.pendingAnchor = null; appState.follow = true; }
	// PLAN LE2: a patch that dropped window-front entries retained them in the
	// held-earlier segment, so earlier entries exist above the window again
	// even if the last full view started at the transcript beginning.
	const droppedFront = Array.isArray(msg.droppedIds) && msg.droppedIds.length > 0;
	if (droppedFront) appState.hasEarlier = true;
	if (applied.changed || applied.liveChanged) renderViewEntries(applied.entries, msg.conversationId, applied.versions);
	applyViewFields(msg, applied.entries);
	// SCROLL-HISTORY-FIX: window-front entries dropped into the held segment
	// while the reader is parked near the top produce no scroll event; page now.
	if (droppedFront) maybeLoadEarlier();
}
// PLAN LE2: one backward page (ascending) prepended to the held segment. The
// render restores the old pixel top (follow is false while scrolled up), then
// the scroll jumps by the prepended height so the visible message stays put.
// A duplicate-only page clears hasEarlier so the scroll listener cannot loop
// re-requesting the same page when the server says nothing new was added.
function onViewEarlierMessage(msg) {
	const rid = msg.requestId;
	if (msg.conversationId !== appState.viewConvId) {
		// A reply for a previous chat: free the slot only if this request owns
		// it, so a stale-page handler cannot strand the new chat's loader.
		if (rid !== undefined && rid === appState.earlierRequestId) { appState.earlierRequestId = null; appState.earlierLoading = false; }
		if (rid !== undefined) appState.earlierGens.delete(rid);
		return;
	}
	// SCROLL-HISTORY-FIX: per-request ownership. This page is judged by the
	// generation it was fetched against (recorded in earlierGens at send),
	// not by whatever the single slot holds now; only the slot owner frees
	// the slot, so a late reply cannot clobber a retry already in flight.
	const fetchGeneration = rid !== undefined ? appState.earlierGens.get(rid) : appState.earlierGeneration;
	const isCurrent = rid === undefined || rid === appState.earlierRequestId;
	if (isCurrent) { appState.earlierRequestId = null; appState.earlierLoading = false; }
	if (rid !== undefined) appState.earlierGens.delete(rid);
	// Reviewer M1: a page fetched against an older baseline (a full resync
	// landed while the scan was in flight) must not prepend below the new
	// window — it would leave a silent gap. Ignore it without touching
	// hasEarlier; the full view that rebaselined us recomputed that flag.
	// A present-but-unknown rid (its fetch-generation record evicted from
	// the FIFO cap, or never recorded) cannot be judged safe either, so it
	// discards the same way rather than prepending fail-open.
	const unknownRid = rid !== undefined && fetchGeneration === undefined;
	if (unknownRid || (fetchGeneration !== undefined && fetchGeneration !== viewPatchStore.generation())) {
		// Discarded against the new baseline: retry immediately against it —
		// a reader parked at the top gets no scroll event to retry from.
		if (appState.earlierRequestId === null) maybeLoadEarlier();
		return;
	}
	if (!isCurrent && appState.earlierRequestId !== null) return; // a retry is already fetching this cursor; its reply delivers the page
	const prevHeight = out.scrollHeight;
	const applied = viewPatchStore.prependEarlier(msg.entries, fetchGeneration);
	// A duplicate reply (e.g. the first reply landed just before the 30s
	// request timeout fired and a retry was sent) changes nothing but is not
	// proof the transcript start was reached: its first id is the current
	// oldest, so paging can continue above it. Only a page that adds nothing
	// AND starts above the oldest (genuinely nothing new there) stops paging.
	const firstId = Array.isArray(msg.entries) && msg.entries.length ? msg.entries[0]?.id : undefined;
	const oldestId = viewPatchStore.oldestId();
	const dupPage = !applied.changed && oldestId !== undefined && (typeof firstId === "string" || typeof firstId === "number") && String(firstId) === String(oldestId);
	appState.hasEarlier = Boolean(msg.hasMore) && (applied.changed || dupPage);
	if (!applied.changed) return;
	renderViewEntries(applied.entries, msg.conversationId);
	if (!appState.anchor) { out.scrollTo({ top: anchoredScrollTop(out.scrollTop, out.scrollHeight - prevHeight), behavior: "instant" }); appState.lastTop = out.scrollTop; } // SCROLL-ON-SEND: while anchored the render tail re-pins by rect
	// SCROLL-HISTORY-FIX: chain the next page when a short page leaves the
	// reader still near the top (the anchor jump may not fire a scroll event
	// if the height delta is zero); a no-change page returns above without
	// reaching here, so this cannot loop on duplicates.
	maybeLoadEarlier();
}
function onResultKind(msg) {
	// Arch F PR3-4: kind preserves the deleted answer-result/push-result/api-key-error
	// routing; delegate-cancel results still have no consumer branch (settled by
	// requestId at the head of handleMessage, exactly as before).
	if (msg.kind === "push" && !msg.ok) {
		decided.delete(msg.key);
		toast(msg.error, "error");
		renderPushes(appState.lastPushes);
	} else if (msg.kind === "answer" && !msg.ok) {
		answered.delete(msg.key);
		toast(msg.error, "error");
		renderQuestions(appState.lastQuestions);
	} else if (msg.kind === "api-key" && !msg.ok) formStatus(voiceMsg, msg.error, "error");
}
function onReviewMessage(msg) {
	showReview(msg);
	formStatus(settingsMsg, msg.on ? "Review is on for this chat." : "Review is off for this chat.", "ok");
}
function onBillionContextMessage(msg) {
	showBillionContext(msg.config);
	formStatus(settingsMsg, msg.on ? "Fold context is on for this chat." : "Fold context is off for this chat (compaction is on).", "ok");
}
function onThinkingMessage(msg) {
	showThinking(msg);
	formStatus(settingsMsg, msg.level ? `Thinking is ${msg.level} for this chat.` : `Thinking follows the default (${msg.global ?? "off"}) for this chat.`, "ok");
}
function onChatModelMessage(msg) {
	showChatModel(msg.model);
}
function onKeepGoingMessage(msg) {
	showKeepGoing(msg);
	formStatus(settingsMsg, msg.on ? "Keep going is on for this chat." : "Keep going is off for this chat.", "ok");
}
function onOpenMessage(msg) {
	appState.openId = msg.conversationId;
	updateTabIndicator(); // a stored view-before-open overlay now applies to this chat (TAB review fix)
	// Branch-entry/elapsed state intentionally NOT reset here: the server sends the initial view
	// before open, and the view handler resets both on conversation change (see resetWorkingTimer).
	refreshDeleteChatBtn();
	if (appState.unreadById[String(appState.openId)]) { delete appState.unreadById[String(appState.openId)]; saveUnread(); } // opening clears its unread dot (UNREAD1)
	if (!appState.restorePending) saveLastChat(appState.openId); // remember as the last open chat (see restorePending above)
	appState.follow = true; // a newly opened chat starts at its newest message
	toastView.hide(); // VF1 review: a stale sticky error toast does not follow the user into another chat
	appState.autoRead = { baseline: undefined };
	exitConversation(); // opening a (possibly different) chat ends any voice conversation
	// Opening a chat in a collapsed folder shows that folder, so the open chat is never hidden.
	if (msg.folder && appState.collapsed.delete(msg.folder)) tryLocalSet(collapsedKey, JSON.stringify([...appState.collapsed]));
	titleEl.textContent = msg.title;
	if (msg.subagent && msg.subagent.parentId) {
		appState.subagentParentId = msg.subagent.parentId;
		subagentBannerTextEl.textContent = `Subagent chat — ${msg.subagent.role}`;
		subagentBannerEl.hidden = false;
	} else {
		appState.subagentParentId = null;
		subagentBannerEl.hidden = true;
	}
	instrText.value = msg.instructions ?? "";
	formStatus(instrMsg, "");
	appState.openFolder = typeof msg.folder === "string" ? msg.folder : "";
	crumbEl.textContent = folderLabelText(appState.openFolder) ?? "";
	crumbEl.title = appState.openFolder ? `/workspace/${appState.openFolder}` : "";
	folderNoteEl.textContent = !appState.openFolder ? "" : isUnfiledFolder(appState.openFolder) ? `Unfiled — this chat has its own folder /workspace/${appState.openFolder}.` : `Folder /workspace/${appState.openFolder} — folder settings (model, pushes without asking) apply to every chat here.`;
	setStatus("ok");
	formStatus(newMsg, "");
	input.focus(); // a newly opened (or created) chat is ready to type in, no click needed
	sendMsg({ type: "chat.list" });
	sendMsg({ type: "schedule.list" });
}
function onChatsMessage(msg) {
	appState.mainChatId = msg.mainId;
	refreshDeleteChatBtn();
	// QN6: store the chat list before handling attention, or a first-load notification
	// for a background chat finds no title yet and falls back to "Pi Durable".
	if (Array.isArray(msg.chats)) appState.lastChats = msg.chats;
	noteWorkingMap(workingByIdFromChats(msg.chats));
	noteFailedMap(failedByIdFromChats(msg.chats));
	noteAttentionMap(msg.attention ?? {});
	renderChats(msg.chats, msg.granted, msg.pinned, msg.chatOrder);
	// First chat list after a load: reopen the last open chat if it is still there.
	if (appState.restorePending) {
		appState.restorePending = false;
		const decision = lastChatDecision(appState.pendingRestoreId, appState.openId, msg.mainId, msg.chats);
		appState.pendingRestoreId = null;
		if (decision.action === "open") sendMsg({ type: "chat.open", conversationId: decision.id });
		else if (decision.action === "save-open") saveLastChat(appState.openId);
		else if (decision.action === "forget") forgetLastChat();
	}
}
function onChatsWorkingMessage(msg) {
	// A chat started or stopped working (tracked server-side from pi.live). Re-render the sidebar rows.
	noteWorkingMap(msg.working ?? {});
	noteFailedMap(msg.failed ?? {});
	noteAttentionMap(msg.attention ?? {});
	if (Object.keys(msg.working ?? {}).length) toastView.hide(); // VF1 review: a new run (typed or spoken retry) clears a stale sticky error toast
	if (appState.lastChats.length) renderChats();
}
function onVoiceMessage(msg) {
	voiceOn(msg.ttsAvailable, msg.sttAvailable);
	voicedebugBtn.hidden = !(msg.ttsAvailable === true || msg.sttAvailable === true); // VF3: debug buttons need only one voice server (unlike Conversation)
	voicedebugdownloadBtn.hidden = voicedebugBtn.hidden;
	if (appState.audioSaving) {
		appState.audioSaving = false;
		if (msg.ttsAvailable) { stopSpeech(); appState.cachedSpeech = null; } // a saved voice address ends any in-flight sequence before the replay cache is dropped, so no later chunk is sent to the new server mid-reply or re-stored as a mixed-voice cache entry
		formStatus(audioUrlMsg, `Saved. Text-to-speech ${msg.ttsAvailable ? "on" : "off"}, speech-to-text ${msg.sttAvailable ? "on" : "off"}.`, "ok");
	}
}
function onVoiceTextMessage(msg) {
	appState.sttPending = false; // an STT response resolves the STT wait only; it never touches a TTS wait
	if (appState.convoOn && appState.convoPhase === "transcribing") {
		if (!msg.text || !msg.text.trim()) {
			setVoiceMsg("Didn't catch that — listening again. Click Conversation to stop.");
			appState.convoPhase = "listening";
			refreshConvoBtn();
			startListening().then((started) => { if (!started && appState.convoOn && appState.convoPhase === "listening") exitConversation(); });
		} else {
			input.value = msg.text;
			growInput();
			appState.convoPhase = "thinking";
			refreshConvoBtn();
			armConvoThinkingGrace(); // entering thinking arms the strand-recovery grace
			send("followUp");
			voiceSocket.markTiming("runStarted", undefined, msg.turnId);
		}
	} else {
		setVoiceMsg("");
		input.value = msg.text;
		growInput();
		input.focus();
	}
}
function onVoiceAudioMessage(msg) {
	const retired = appState.retiredTtsGen !== null && appState.retiredTtsGen === appState.ttsGen;
	const late = appState.ttsLate && !appState.ttsPending;
	if (retired) {
		// A retired outstanding chunk (retirePendingSpeech) answered late: a single-chunk sequence's
		// bytes are cached under pendingText exactly like the watchdog-late branch below, but consume
		// it quietly — never exit Conversation and never overwrite the phase message while Conversation
		// is on. A multi-chunk chunk is discarded instead: a partial sequence is never cached. This
		// runs before the TTS wait is finished, so it cannot clear a new turn's STT wait (sttPending).
		const lateText = appState.pendingText;
		const retiredChunks = appState.deadSpeechChunks;
		try {
			const samples = wavToPcm16(Uint8Array.from(atob(msg.audio), (c) => c.charCodeAt(0)));
			if (retiredChunks === 1 && lateText) appState.cachedSpeech = { text: lateText, samples: [samples] };
			if (retiredChunks === 1 && lateText) appState.cachedSpeechKey = speechCacheKey(lateText, appState.pendingSpeechTag, appState.pendingSpeechVoiceKey || speechVoiceKey(appState.current));
		} catch {
			if (!appState.convoOn && retiredChunks === 1) setVoiceMsg("The speech server returned audio this browser could not play.");
		}
		consumeRetiredSpeech();
	} else {
		finishVoiceWait();
		if (late && appState.pendingText) {
			const lateText = appState.pendingText;
			const lateChunks = appState.deadSpeechChunks;
			try {
				const samples = wavToPcm16(Uint8Array.from(atob(msg.audio), (c) => c.charCodeAt(0)));
				if (lateChunks === 1) {
					appState.cachedSpeech = { text: lateText, samples: [samples] };
					appState.cachedSpeechKey = speechCacheKey(lateText, appState.pendingSpeechTag, appState.pendingSpeechVoiceKey || speechVoiceKey(appState.current));
				}
			} catch {
				if (lateChunks === 1) setVoiceMsg("The speech server returned audio this browser could not play.");
			}
			appState.pendingText = null;
			appState.pendingSpeechTag = "";
			appState.pendingSpeechVoiceKey = "";
			appState.ttsLate = false;
			appState.deadSpeechChunks = null;
			if (appState.convoOn) exitConversation(); // late audio is handled above, never played, and ends a conversation
		} else {
			handleSpeechAudio(msg.audio);
		}
	}
}
function onResultErrorRetired(msg) {
	// A retired outstanding request errored: consume it quietly BEFORE the sttPending branch —
	// no exit, no message overwrite, and never clear a new turn's STT wait.
	consumeRetiredSpeech();
}
function onResultErrorStt(msg) {
	appState.sttPending = false;
	finishVoiceWait();
	invalidateSpeechSequence();
	appState.deadSpeechChunks = null;
	appState.pendingText = null;
	appState.pendingSpeechTag = "";
	appState.ttsLate = false;
	appState.retiredTtsGen = null;
	setVoiceMsg(msg.type === "result" ? msg.error : msg.message);
	const errText = msg.type === "result" ? msg.error : msg.message;
	if (errText) toast(errText, "error"); // VF1: sticky error toast survives the phase overwrite of #audiomsg
	if (appState.convoOn) exitConversation();
}
function onResultErrorTts(msg) {
	finishVoiceWait();
	invalidateSpeechSequence();
	appState.deadSpeechChunks = null;
	appState.pendingText = null;
	appState.pendingSpeechTag = "";
	appState.ttsLate = false;
	setVoiceMsg(msg.type === "result" ? msg.error : msg.message);
	const errText = msg.type === "result" ? msg.error : msg.message;
	if (errText) toast(errText, "error"); // VF1: sticky error toast survives the phase overwrite of #audiomsg
	if (appState.convoOn) exitConversation();
}
function onResultErrorLate(msg) {
	// The watchdog already told the user it took too long; a late error for that request is
	// consumed quietly instead of overwriting the timeout message or falling to the generic branch.
	appState.ttsLate = false;
	appState.pendingText = null;
	appState.pendingSpeechTag = "";
	appState.retiredTtsGen = null;
	appState.deadSpeechChunks = null;
	if (appState.convoOn) exitConversation();
}
function onVoiceErrorMessage(msg) {
	// Voice-socket failures reuse the same result-error cascade as main-socket results
	// (retired -> stt -> tts -> late), minus the audioSaving branch (that flag belongs to
	// the main-socket settings save, never to a voice reply).
	if (appState.retiredTtsGen !== null && appState.retiredTtsGen === appState.ttsGen) { onResultErrorRetired(msg); return; }
	if (appState.sttPending) { onResultErrorStt(msg); return; }
	if (appState.ttsPending) { onResultErrorTts(msg); return; }
	if (appState.ttsLate && !appState.ttsPending) { onResultErrorLate(msg); return; }
	onGenericResultError(msg);
}
function onResultErrorAudioSaving(msg) {
	appState.audioSaving = false;
	formStatus(audioUrlMsg, msg.type === "result" ? msg.error : msg.message, "error");
}
function onGenericResultError(msg) {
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
}
function onChatInstructionsMessage(msg) {
	instrText.value = msg.instructions ?? "";
	formStatus(instrMsg, msg.instructions ? "Saved. Applies from the next request." : "Cleared for this chat.", "ok");
}
function onSchedulesMessage(msg) {
	showSchedules(msg.schedules);
}
function onFolderDeletedMessage(msg) {
	if (msg.folder === appState.wsFolder) { appState.wsFolder = null; syncFolderNav(); }
	if (appState.collapsed.delete(msg.folder)) tryLocalSet(collapsedKey, JSON.stringify([...appState.collapsed]));
	if (appState.expanded.delete(msg.folder)) tryLocalSet(expandedKey, JSON.stringify([...appState.expanded]));
	formStatus(newMsg, "Deleted folder " + msg.folder + ".", "ok");
	setStatus("ok");
}
function onFolderRenamedMessage(msg) {
	// Reviewer MEDIUM: a rename broadcast reload must not silently discard unsaved edits;
	// while dirty, keep the forms (they hold the same settings under the new name) and only retitle.
	if (msg.folder === appState.wsFolder) { appState.wsFolder = msg.newFolder; syncFolderNav(); if (!wsFormsDirty()) loadWorkspace(msg.newFolder); else wsTitle.textContent = "Folder settings /workspace/" + msg.newFolder; }
	if (msg.folder === appState.openFolder) { appState.openFolder = msg.newFolder; crumbEl.textContent = folderLabelText(appState.openFolder) ?? ""; crumbEl.title = appState.openFolder ? `/workspace/${appState.openFolder}` : ""; folderNoteEl.textContent = !appState.openFolder ? "" : isUnfiledFolder(appState.openFolder) ? `Unfiled — this chat has its own folder /workspace/${appState.openFolder}.` : `Folder /workspace/${appState.openFolder} — folder settings (model, pushes without asking) apply to every chat here.`; }
	if (appState.collapsed.delete(msg.folder)) { appState.collapsed.add(msg.newFolder); tryLocalSet(collapsedKey, JSON.stringify([...appState.collapsed])); }
	if (appState.expanded.delete(msg.folder)) { appState.expanded.add(msg.newFolder); tryLocalSet(expandedKey, JSON.stringify([...appState.expanded])); }
	formStatus(newMsg, `Renamed folder ${msg.folder} to ${msg.newFolder}.`, "ok");
	setStatus("ok");
}
function onWorkspaceMessage(msg) {
showWorkspace(msg);
}
function onWorkspaceAgentsMessage(msg) {
showWorkspaceAgents(msg);
}
// Search-engine settings (Settings page): options are built once from the server payload (provider list +
// has-key booleans only — key values never reach the browser); the key field stays blank and a typed key
// replaces the saved one. The self-hosted URL row shows only for SearXNG.
function showSearchSettings(search) {
	const sel = /** @type {HTMLSelectElement | null} */ (document.getElementById("searchprovider"));
	const url = /** @type {HTMLInputElement | null} */ (document.getElementById("searchurl"));
	if (!sel || !url || !search) return;
	if (document.activeElement !== sel) {
		sel.replaceChildren();
		const auto = document.createElement("option");
		auto.value = "";
		auto.textContent = "Automatic (zero-config default)";
		sel.append(auto);
		for (const p of search.providers ?? []) {
			const opt = document.createElement("option");
			opt.value = p.id;
			opt.textContent = p.label + (p.hasKey ? " — key saved" : p.needsKey ? " — no key saved" : "");
			sel.append(opt);
		}
	}
	if (document.activeElement !== sel) sel.value = search.provider ?? "";
	if (document.activeElement !== url) url.value = search.baseUrl ?? "";
	url.style.display = sel.value === "searxng" ? "" : "none";
	const selDef = (search.providers ?? []).find((p) => p.id === sel.value);
	const msgEl = document.getElementById("searchmsg");
	if (msgEl) msgEl.textContent = selDef ? `Selected: ${selDef.label}. Applies when saved.` : "Automatic provider selection (zero-config default).";
}
function onSettingsMessage(msg) {
showSettings(msg);
showSearchSettings(msg.search);
}
function onAuthMessage(msg) {
showKey(msg.anthropic, msg.providers);
}
function onBuildMessage(msg) {
checkBuild(msg.id);
}
function onMcpMessage(msg) {
showMcp(msg);
}
function onSecretsMessage(msg) {
 showSecrets(msg); portalSend({ type: "portal.status" }); 
}
function onPortalMessage(msg) {
showPortal(msg);
}
function onPortalScanMessage(msg) {
showPortalScan(msg);
}
function onPortalTestMessage(msg) {
	portalTestOut.hidden = false;
	portalTestOut.textContent = `${msg.name}: ${msg.ok ? "ok" : "failed"}\n${msg.output || ""}`;
	formStatus(portalMsg, "");
}
function onApiKeysMessage(msg) {
	showApiKeys(msg.keys);
	formStatus(voiceMsg, "");
}
function onApiKeyCreatedMessage(msg) {
	voiceKey.value = msg.key;
	voiceNew.hidden = false;
	voiceLabel.value = "";
	formStatus(voiceMsg, "Key created.", "ok");
}

const HANDLERS = {
	"view": onViewMessage,
	"view-earlier": onViewEarlierMessage,
	"view-patch": onViewPatchMessage,
	"review": onReviewMessage,
	"billioncontext": onBillionContextMessage,
	"thinking": onThinkingMessage,
	"chatmodel": onChatModelMessage,
	"keepgoing": onKeepGoingMessage,
	"open": onOpenMessage,
	"chats": onChatsMessage,
	"chats-working": onChatsWorkingMessage,
	"voice": onVoiceMessage,
	"chat-instructions": onChatInstructionsMessage,
	"schedules": onSchedulesMessage,
	"folder-deleted": onFolderDeletedMessage,
	"folder-renamed": onFolderRenamedMessage,
	"workspace": onWorkspaceMessage,
	"workspace-agents": onWorkspaceAgentsMessage,
	"settings": onSettingsMessage,
	"auth": onAuthMessage,
	"build": onBuildMessage,
	"mcp": onMcpMessage,
	"secrets": onSecretsMessage,
	"portal": onPortalMessage,
	"portal-scan": onPortalScanMessage,
	"portal-test": onPortalTestMessage,
	"api-keys": onApiKeysMessage,
	"api-key-created": onApiKeyCreatedMessage,
};

function handleMessage(e) {
	const msg = JSON.parse(e.data);
	// Arch F PR3-2/PR3-5: a stamped reply settles its pending panel promise (see the
	// sendMsg comment for the removed registry); per-type routing below is unchanged.
	wsRequester.settle(msg);
	// SCROLL-HISTORY-FIX: a late view-earlier page is exempt from the drop — it
	// carries data, not a toast, and onViewEarlierMessage generation guard +
	// dedupe make applying it safe; dropping it stranded top-parked readers.
	const lateReply = wsRequester.consumeLate(msg.requestId);
	if (lateReply && msg.type !== "view-earlier") return; // late reply to a timed-out request: the timeout rejection already reported it; do not toast a second time (a late view-earlier page still routes to its handler, which judges it by fetch generation)
	if (msg.type === "result" && msg.kind) { onResultKind(msg); return; }
	if ((msg.type === "result" || msg.type === "error") && appState.retiredTtsGen !== null && appState.retiredTtsGen === appState.ttsGen) { onResultErrorRetired(msg); return; }
	if ((msg.type === "result" || msg.type === "error") && appState.sttPending) { onResultErrorStt(msg); return; }
	if ((msg.type === "result" || msg.type === "error") && appState.ttsPending) { onResultErrorTts(msg); return; }
	if ((msg.type === "result" || msg.type === "error") && appState.ttsLate && !appState.ttsPending) { onResultErrorLate(msg); return; }
	if ((msg.type === "result" || msg.type === "error") && appState.audioSaving) { onResultErrorAudioSaving(msg); return; }
	const handler = Object.hasOwn(HANDLERS, msg.type) ? HANDLERS[msg.type] : undefined; // PR7 review LOW: own-property lookup (prototype names like "toString" must not route), parity with src/ws/router.ts
	if (handler) { handler(msg); return; }
	if (msg.type === "result" || msg.type === "error") onGenericResultError(msg);
}

// The chat box is a textarea: Enter sends, Shift+Enter starts a new line. It grows with the text (capped by CSS max-height).
function growInput() {
	input.style.height = "auto";
	input.style.height = Math.min(input.scrollHeight, 160) + "px";
}
input.addEventListener("input", growInput);
input.onkeydown = (e) => {
	if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
		e.preventDefault();
		(/** @type {HTMLFormElement} */ (document.getElementById("f"))).requestSubmit();
	}
};
const send = (whenBusy) => {
	const text = input.value.trim();
	if (!text) return;
	if (!sendMsg({ type: "chat.submit", content: text, whenBusy })) return; // socket not open: keep the typed text instead of losing it
	input.value = "";
	growInput();
	appState.follow = true; // sending is a clear sign the person wants to see the answer
	// SCROLL-ON-SEND: an idle send anchors the view to the entry it creates (baseline = newest own turn already rendered); busy/steer sends keep plain follow so the live reply is not stolen. Voice conversation sends funnel through here.
	if (whenBusy !== "steer" && !(appState.workingById && appState.workingById[String(appState.viewConvId)])) { appState.pendingAnchor = { conversationId: appState.viewConvId, baselineId: appState.lastOwnEntryId ?? null }; appState.anchor = null; } else { appState.pendingAnchor = null; appState.anchor = null; } // SCROLL-ON-SEND review F2: a busy/steer send cancels any anchor a prior send or voice turn set, keeping plain follow
	toastView.hide(); // VF1 review: sending again clears a stale sticky error toast
};
document.getElementById("f").onsubmit = (e) => {
	e.preventDefault();
	send("followUp");
};
document.getElementById("steer").onclick = () => send("steer");

document.addEventListener("keydown", (e) => {
	// An open attach menu owns Escape (its handler below closes it); do not also close the drawer/panel.
	if (e.key === "Escape" && !attachMenu.hidden) return;
	const dialogOpen = !!document.querySelector("dialog[open]");
	// An open chat panel owns Esc first: Esc closes it and returns focus to its button. An open
	// dialog (e.g. Folder settings opened from the panel) keeps priority, as before, so Esc does
	// not reach the panel behind it.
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
	if (e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === "k") {
		if (!dialogOpen) {
			e.preventDefault();
			if (appState.railOn) applyRail(false);
			if (phoneMq.matches) openChatsDrawer();
			chatSearch.focus();
			chatSearch.select();
		}
		return;
	}
});

// Voice (audio.cpp via the app server). Audio is not stored: a clip is sent and its text goes into the input box for
// checking, replies are spoken on request, or — with Conversation on — in a loop: listen, transcribe, send,
// speak the reply, then listen again until the toggle is pressed or a playback/TTS error ends it.
// The voice functions live in public/voice/ (PLAN Voice V0-1); app.js keeps only the wiring below, the
// WS voice handlers above, and the Conversation button wiring (convoBtn.onclick) further down. Cross-module
// calls are late-bound wrappers: every wrapper fires only from events/timers/sockets after module eval.
let conversation;
let bargeIn = null;
// VF3: opt-in, per-load voice debug capture (RAM only; see public/voice/debug-capture.js).
const voiceDebug = createDebugCapture({ now: () => Date.now() });
const voiceSocket = createVoiceSocket({
	getChatId: () => appState.openId,
	onText: (msg) => onVoiceTextMessage(msg),
	onAudio: (msg) => onVoiceAudioMessage(msg),
	onError: (msg) => onVoiceErrorMessage(msg),
	onTurnClosed: (msg) => capture.handleTurnClosed(msg),
	onReplyFrame: (frame) => player.handleReplyFrame(frame),
	onReplyEnd: (msg) => player.handleReplyEnd(msg),
	onInterrupt: (msg) => bargeIn?.handleInterrupt(msg),
});
voiceSocket.connect();
const player = createPlayer({
	appState, sendVoiceTts: (text) => voiceSocket.sendTts(text), markFirstSoundPlayed: () => voiceSocket.markTiming("firstSoundPlayed"),
	sendReplyTextPlayed: (turnId) => voiceSocket.sendReplyTextPlayed(turnId),
	setVoiceMsg: (text) => conversation.setVoiceMsg(text),
	advanceConversation: (...args) => conversation.advanceConversation(...args),
	settleConversation: (...args) => conversation.settleConversation(...args),
	exitConversation: (...args) => conversation.exitConversation(...args),
	refreshConvoBtn: (...args) => conversation.refreshConvoBtn(...args),
	SPEAK_TIMEOUT_MS, SPEECH_CHUNK_CHARS, SPEECH_CACHE_MAX_CHUNKS, SPEECH_CACHE_MAX_BYTES,
	debug: voiceDebug, // VF3
});
const capture = createCapture({
	appState, sendVoiceStt: (audio, mime) => voiceSocket.sendStt(audio, mime), convoBtn, MIC_MAX_MS,
	beginTurn: () => voiceSocket.beginTurn(), sendFrame: (kind, turnId, payload) => voiceSocket.sendFrame(kind, turnId, payload),
	sendTurnEnd: (reason) => voiceSocket.sendControl("turn.end", { reason }), sendTurnStart: () => voiceSocket.sendControl("turn.start"),
	setVoiceMsg: (text) => conversation.setVoiceMsg(text),
	exitConversation: (...args) => conversation.exitConversation(...args),
	refreshConvoBtn: (...args) => conversation.refreshConvoBtn(...args),
	clearConvoThinkingGrace: (...args) => conversation.clearConvoThinkingGrace(...args),
	armConvoThinkingGrace: (...args) => conversation.armConvoThinkingGrace(...args),
	stopSpeech: player.stopSpeech,
	retirePendingSpeech: player.retirePendingSpeech,
	onBargeInSpeech: () => bargeIn?.handleSpeechStart(),
	debug: voiceDebug, // VF3
});
bargeIn = createBargeIn({
	appState,
	pausePlayback: () => player.pausePlayback(),
	resumePlayback: () => player.resumePlayback(),
	clearPlayback: () => player.stopSpeech(),
	sendPlaybackPaused: (turnId, playedSamples) => voiceSocket.sendPlaybackPaused(turnId, playedSamples),
	sendPlaybackResumed: (turnId) => voiceSocket.sendPlaybackResumed(turnId),
	beginBargeTurn: () => capture.startBargeTurn(),
	discardBargeTurn: () => capture.discardBargeTurn(),
	refreshConvoBtn: (...args) => conversation.refreshConvoBtn(...args),
	setVoiceMsg: (text) => conversation.setVoiceMsg(text),
	debug: voiceDebug, // VF3
});
conversation = createConversation({
	appState, audioMsg, convoBtn, items,
	CONVO_ADVANCE_DELAY_MS, CONVO_THINKING_GRACE_MS,
	speakText: player.speakText,
	stopSpeech: player.stopSpeech,
	invalidateSpeechSequence: player.invalidateSpeechSequence,
	retirePendingSpeech: player.retirePendingSpeech,
	startListening: capture.startListening,
	onBargeInReset: () => { bargeIn?.reset(); },
	onConversationExit: () => setVoiceKeepGoingHold(false),
	debug: voiceDebug, // VF3
});
const { voiceOn, setVoiceMsg, consumeRetiredSpeech, maybeReadAloud, refreshConvoBtn, exitConversation, settleConversation, armConvoThinkingGrace } = conversation;
const { stopSpeech, unlockAudio, invalidateSpeechSequence, finishVoiceWait, handleSpeechAudio } = player;
const { startListening } = capture;

// Browser notifications opt-in (BN): the choice lives in this browser only (localStorage), and turning it
// on requests Notification permission from that click. Both the pref and permission are required to notify.
notifyBox.checked = tryLocalGet("pdw.notify") === "1";
notifyBox.onchange = () => {
	tryLocalSet("pdw.notify", notifyBox.checked ? "1" : "0");
	if (!notifyBox.checked) return;
	if (!("Notification" in window)) {
		notifyBox.checked = false;
		tryLocalSet("pdw.notify", "0");
		toast("Browser notifications are not supported in this browser.", "warn");
		return;
	}
	// Permission denied/dismissed/rejected: the pref must not stay "on" — revert the checkbox
	// and the saved pref (unless the person already turned it back off while the prompt was up).
	const revertNotify = () => { if (!notifyBox.checked) return false; notifyBox.checked = false; tryLocalSet("pdw.notify", "0"); return true; };
	if (Notification.permission === "default") {
		try {
			Promise.resolve(Notification.requestPermission()).then((p) => {
				if (p !== "granted" && revertNotify()) toast("Browser notifications stay off until permission is granted.", "warn");
			}, () => { if (revertNotify()) toast("Browser notifications could not be requested in this browser.", "warn"); });
		} catch { if (revertNotify()) toast("Browser notifications could not be requested in this browser.", "warn"); } // a synchronous throw must not leave the pref stuck on
	} else if (Notification.permission === "denied") {
		if (revertNotify()) toast("Browser notifications are blocked in the browser's site settings.", "warn");
	}
};

// QN3: browsers only show the permission prompt from a user gesture, and the Settings toggle is
// easy to miss, so when a background chat is waiting but notifications are not actually
// granted+on, show an in-app bar whose Allow button makes the request. Granting also enables
// the pref and immediately alerts for the currently parked background items.
function maybeShowNotifyBar() {
	if (!notifyBar) return;
	if (appState.notifyPromptDismissed || !("Notification" in window) || !notifyPromptNeeded({ permission: Notification.permission, enabled: notifyBox.checked })) {
		notifyBar.hidden = true;
		return;
	}
	notifyBar.hidden = false;
}
function fireCurrentAttentionNotifications() {
	for (const [id, entry] of Object.entries(appState.attentionById)) {
		if (String(id) === String(appState.openId)) continue;
		const known = appState.lastChats.find((c) => String(c.id) === id);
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
	appState.notifyPromptDismissed = true;
	if (notifyBar) notifyBar.hidden = true;
	if (!("Notification" in window)) return;
	let permission = Notification.permission;
	if (permission === "default") {
		try { permission = await Notification.requestPermission(); } catch { return; }
	}
	if (permission !== "granted") { toast(permission === "denied" ? "Browser notifications are blocked for this site — allow notifications in your browser's site settings for this origin, then try again." : "Browser notifications stay off until permission is granted.", "warn"); return; }
	notifyBox.checked = true;
	tryLocalSet("pdw.notify", "1");
	toast("Browser notifications on — we'll alert you when a chat is waiting.", "ok");
	fireCurrentAttentionNotifications();
};
if (notifyNotNow) notifyNotNow.onclick = () => { appState.notifyPromptDismissed = true; if (notifyBar) notifyBar.hidden = true; };

function copyButton(text) {
	const b = document.createElement("button");
	b.type = "button";
	b.className = "copybtn";
	b.textContent = "Copy";
	b.title = "Copy this reply as markdown";
	let copyTimer;
	b.onclick = async () => {
		try {
			await navigator.clipboard.writeText(text);
			b.textContent = "Copied";
		} catch {
			b.textContent = "Copy failed";
		}
		clearTimeout(copyTimer);
		copyTimer = setTimeout(() => (b.textContent = "Copy"), 1500);
	};
	return b;
}
function setVoiceKeepGoingHold(on) {
	const chatId = on ? appState.openId : appState.convoKeepGoingChatId;
	if (on) appState.convoKeepGoingChatId = chatId;
	if (chatId == null) return;
	const sent = sendMsg({ type: "settings.keep-going", voiceHold: on, conversationId: chatId });
	if (!on) appState.convoKeepGoingChatId = null;
	else if (sent === false) { appState.convoKeepGoingChatId = null; exitConversation(); }
}
voicedebugBtn.onclick = () => {
	const on = voiceDebug.toggle();
	voicedebugBtn.setAttribute("aria-pressed", on ? "true" : "false");
	setVoiceMsg(on ? "Voice debug capture on for this page load only. Download the bundle to keep it." : "Voice debug capture off.");
};
voicedebugdownloadBtn.onclick = async () => {
	try {
		const bundle = await voiceDebug.buildBundle();
		const url = URL.createObjectURL(bundle.blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = bundle.filename;
		document.body.appendChild(a);
		a.click();
		a.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
		setVoiceMsg("Saved voice debug bundle " + bundle.filename + ".");
	} catch {
		setVoiceMsg("The voice debug bundle could not be created.");
	}
};
convoBtn.onclick = async () => {
	if (appState.micStop) { exitConversation("Conversation stopped: the current recording was discarded."); return; }
	if (appState.convoStarting) { appState.convoGen++; return; } // a click during the permission prompt cancels the pending entry
	if (appState.convoOn && appState.convoPhase === "speaking") {
		appState.convoGen++; // barge-in: invalidate the playback continuation, then listen again
		settleConversation();
		stopSpeech();
		appState.convoPhase = "listening";
		refreshConvoBtn();
		const started = await startListening();
		if (!started && appState.convoOn) exitConversation();
		return;
	}
	if (appState.convoOn) { exitConversation(); return; }
	// Entry only: refuse while the model is working. Internal re-listens (advance/barge-in/empty
	// transcript) deliberately skip this — a queued follow-up can keep body.busy set at playback end,
	// and that must not terminate the conversation (the thinking-phase gate covers those paths).
	if (document.body.classList.contains("busy")) {
		setVoiceMsg("The assistant is still working — click Conversation again when it finishes.");
		return;
	}
	unlockAudio();
	let started = false;
	try { started = await startListening(); } catch { started = false; }
	if (!started) { appState.convoOn = false; appState.convoPhase = "off"; refreshConvoBtn(); }
	else if (appState.convoOn) setVoiceKeepGoingHold(true);
};
// File uploads. The server saves each file under a safe name and returns its path in the workspace.
// A whole folder is limited by its total size, not its file count. Files are still sent one request each.
function cancelUpload() {
	appState.uploadCancelled = true;
}
for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(".uploadcancel"))) b.onclick = cancelUpload;
function setUploadBusy(busy) {
	for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(".uploadcancel"))) b.hidden = !busy;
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
	appState.uploadCancelled = false;
	setUploadBusy(true);
	let i = 0;
	let folderPath = "";
	let error = "";
	try {
		const started = await postStage("start", query);
		if (!started.ok) return { saved: 0, failed, top, folderPath, cancelled: false, skipped: list.length, error: started.error || "Upload failed." };
		const id = started.id;
		for (; i < list.length; i++) {
			if (appState.uploadCancelled) break;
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
	const cancelled = appState.uploadCancelled && i < list.length;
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
const closeAttachMenu = () => { attachMenu.hidden = true; document.getElementById("attach").setAttribute("aria-expanded", "false"); };
document.getElementById("attach").onclick = () => {
	attachMenu.hidden = !attachMenu.hidden;
	document.getElementById("attach").setAttribute("aria-expanded", String(!attachMenu.hidden));
};
document.addEventListener("click", (e) => { if (!attachMenu.hidden && !(/** @type {Element} */ (e.target)).closest(".attachwrap")) closeAttachMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !attachMenu.hidden) { closeAttachMenu(); document.getElementById("attach").focus(); } });
document.getElementById("attachfiles").onclick = () => { closeAttachMenu(); document.getElementById("attachfile").click(); };
document.getElementById("attachfolder").onclick = () => { closeAttachMenu(); document.getElementById("attachdirpick").click(); };
document.getElementById("attachfile").onchange = async (e) => {
	const files = Array.from(/** @type {HTMLInputElement} */ (e.target).files);
	(/** @type {HTMLInputElement} */ (e.target)).value = "";
	if (!files.length) return;
	if (appState.openId === null) return showNotice("Open a chat before uploading a file.");
	const paths = [];
	const failed = [];
	for (const file of files) {
		showNotice("Uploading " + file.name + "…");
		const res = await uploadFile(file, "chat=" + appState.openId);
		if (res.ok) paths.push(res.path);
		else failed.push(file.name + ": " + res.error);
	}
	if (paths.length) { input.value = (input.value.trim() ? input.value.trimEnd() + " " : "") + paths.join(" "); growInput(); }
	showNotice(failed.length ? failed.join(" ") : "Uploaded " + paths.length + " file(s). Their paths are in your message.");
	input.focus();
};
document.getElementById("attachdirpick").onchange = async (e) => {
	const files = /** @type {HTMLInputElement} */ (e.target).files;
	(/** @type {HTMLInputElement} */ (e.target)).value = "";
	if (!files || !files.length) return;
	if (appState.openId === null) return showNotice("Open a chat before uploading a folder.");
	const res = await uploadFolder(files, "chat=" + appState.openId, (n, total) => showNotice("Uploading folder: " + n + " of " + total + "…"));
	if (res.error) return showNotice(res.error);
	if (res.saved && res.folderPath) { input.value = (input.value.trim() ? input.value.trimEnd() + " " : "") + res.folderPath; growInput(); }
	showNotice(folderSummary(res));
	input.focus();
};
// Restore the rail preference on load (default expanded). This runs here rather than right after the
// initial setChatWidth call above because applyRail re-renders via renderChats, which reads newFolder
// (declared just above) — still in its temporal dead zone at the width code. lastChats is still empty here, so this first rail render is an empty list.
try { appState.savedRail = parseRail(localStorage.getItem(RAIL_KEY)); } catch { appState.savedRail = false; }
applyRail(appState.savedRail, false);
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
// Models are grouped by provider (Anthropic / OpenAI / Meta Muse). Option values encode provider:modelId
// because the same model id could exist under two providers.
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
// Per-toggle save sequence: a stale failure (toggle flipped off-then-back-on while the
// first request was in flight) must not revert against the newer intent (ABA race).
const toggleSaveSeqs = new Map();
function nextToggleSaveSeq(key) { const seq = (toggleSaveSeqs.get(key) ?? 0) + 1; toggleSaveSeqs.set(key, seq); return seq; }
function toggleSaveIsCurrent(key, seq) { return toggleSaveSeqs.get(key) === seq; }
reviewBox.onchange = () => { const on = reviewBox.checked; const seq = nextToggleSaveSeq("review"); void wsRequester.request({ type: "settings.review", on }).catch((err) => { if (toggleSaveIsCurrent("review", seq) && reviewBox.checked === on) reviewBox.checked = !on; reportSaveError(err); }); };
reviewerSelect.onchange = () => {
	const { provider, modelId } = parseModelValue(reviewerSelect.value);
	void wsRequester.request({ type: "settings.review", reviewerModel: modelId, reviewerProvider: provider }).catch(reportSaveError);
};

// Keep going: the loop continues an answer until it ends with DONE, up to the chosen cap. Per chat.
keepBox.onchange = () => { const on = keepBox.checked; const seq = nextToggleSaveSeq("keep-going"); void wsRequester.request({ type: "settings.keep-going", on }).catch((err) => { if (toggleSaveIsCurrent("keep-going", seq) && keepBox.checked === on) keepBox.checked = !on; reportSaveError(err); }); };
keepMax.onchange = () => void wsRequester.request({ type: "settings.keep-going", maxContinues: Number(keepMax.value) }).catch(reportSaveError);
// Billion-context folding: per chat, on by default (server sends billionContext with each view).
bcBox.onchange = () => { const on = bcBox.checked; const seq = nextToggleSaveSeq("billion-context"); void wsRequester.request({ type: "settings.billion-context", on }).catch((err) => { if (toggleSaveIsCurrent("billion-context", seq) && bcBox.checked === on) bcBox.checked = !on; reportSaveError(err); }); };
function sendBcProtection() {
	const list = (value) => value.split(",").map((name) => name.trim()).filter(Boolean);
	return wsRequester.request({ type: "settings.billion-context", protectedTools: list(bcProtected.value), protectedLatestTools: list(bcLatest.value), compressKeepRecent: Number(bcKeepRecent.value || 3), turnAligned: bcTurnAligned.checked }).catch(reportSaveError);
}
bcProtected.onchange = () => void sendBcProtection();
bcLatest.onchange = () => void sendBcProtection();
bcKeepRecent.onchange = () => void sendBcProtection();
bcTurnAligned.onchange = () => void sendBcProtection();
function showBillionContext(cfg) {
	const c = cfg && typeof cfg === "object" ? cfg : {};
	bcBox.checked = typeof cfg === "boolean" ? cfg : c.on !== false;
	if (document.activeElement !== bcProtected) bcProtected.value = (c.protectedTools ?? []).join(", ");
	if (document.activeElement !== bcLatest) bcLatest.value = (c.protectedLatestTools ?? []).join(", ");
	if (document.activeElement !== bcKeepRecent) bcKeepRecent.value = String(c.compressKeepRecent ?? 3);
	bcTurnAligned.checked = !!c.turnAligned;
}
// Delegates: per chat, on by default (server sends delegates with each view).
delegatesBox.onchange = () => { const on = delegatesBox.checked; const seq = nextToggleSaveSeq("delegates"); void wsRequester.request({ type: "settings.delegates", on }).catch((err) => { if (toggleSaveIsCurrent("delegates", seq) && delegatesBox.checked === on) delegatesBox.checked = !on; reportSaveError(err); }); };
function showDelegates(on) {
	delegatesBox.checked = on !== false;
}
function showKeepGoing(k) {
	keepBox.checked = !!k?.on;
	keepMax.value = String(k?.maxContinues ?? 1);
}
// Internet is folder-level only, set in Settings, in the Folders section (Scope: folder vs whole workspace; Internet: folder-level, and the browser tool follows it). There is no per-chat internet override.
// Per-chat thinking: "" means inherit (workspace, then global). Options are limited to the chat model's levels.
function showThinking(th, model) {
	if (!thinkingChat) return;
	const eff = model ?? appState.lastChatModel ?? appState.current?.settings;
	const info = appState.current?.models?.find((x) => x.id === eff?.modelId && (x.provider ?? "anthropic") === (eff?.provider ?? "anthropic"));
	fillThinkingSelect(thinkingChat, info?.thinkingLevels, `Use default (${th?.global ?? "off"})`);
	thinkingChat.value = th?.level ?? "";
}
thinkingChat.onchange = () => void wsRequester.request({ type: "settings.thinking", level: thinkingChat.value || null }).catch(reportSaveError);
function showChatModel(model) {
	if (!model) return;
	appState.lastChatModel = model;
	if (!chatModelSelect?.options?.length) return;
	const def = model.default;
	const found = appState.current?.models?.find((x) => x.id === def?.modelId && (x.provider ?? "anthropic") === (def?.provider ?? "anthropic"));
	const name = found?.id ?? def?.modelId ?? model.modelId;
	chatModelSelect.options[0].text = `Use default (${name})`;
	const isDefault = model.modelId === def?.modelId && (model.provider ?? "anthropic") === (def?.provider ?? "anthropic");
	chatModelSelect.value = isDefault ? "" : `${model.provider ?? "anthropic"}:${model.modelId}`;
}
chatModelSelect.onchange = () => {
	const { provider, modelId } = parseModelValue(chatModelSelect.value);
	void wsRequester.request({ type: "settings.chat-model", provider, modelId }).catch(reportSaveError);
};
function showReview(r) {
	reviewBox.checked = !!r?.on;
	reviewerSelect.value = r?.reviewerModel ? `${r.reviewerProvider ?? "anthropic"}:${r.reviewerModel}` : "";
}
// Chat options popover replaced by the chat panel drawer: a click outside the panel closes it
// (the panel button toggles it separately, and its contains check here keeps that click from
// re-closing it). Escape is handled first in the global keydown handler above.
document.addEventListener("click", (e) => {
	if (!panelEl.hidden && !panelEl.contains(/** @type {Node} */ (e.target)) && !panelBtn.contains(/** @type {Node} */ (e.target)) && !modelChipEl.contains(/** @type {Node} */ (e.target)) && !ctxRingEl.contains(/** @type {Node} */ (e.target)) && !(e.target instanceof Element && e.target.closest("dialog"))) closeChatPanel(false);
	if (document.body.classList.contains("chats-open") && !chatsEl.contains(/** @type {Node} */ (e.target)) && e.target !== chatsBtn && !chatsBtn.contains(/** @type {Node} */ (e.target)) && !(e.target instanceof Element && e.target.closest("dialog"))) closeChatsDrawer(false);
});

// Settings bar: model and context limit, applied to every chat. The limit is in tokens; the server checks it.

// Global settings dialog.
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
 // page clock, ms; 0 means locked
// Card 4B: the header chip toggles the expanded unlock form; applyUnlock below drives its text/countdown (existing timer).
unlockChip.onclick = () => {
	unlockBar.hidden = !unlockBar.hidden;
	unlockChip.setAttribute("aria-expanded", String(!unlockBar.hidden));
};
const isUnlocked = () => appState.unlockUntil > Date.now();
function fmtLeft(ms) {
	const s = Math.max(0, Math.ceil(ms / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function setUnlockLeft(leftMs) {
	appState.unlockUntil = leftMs > 0 ? Date.now() + leftMs : 0;
	applyUnlock();
}
function applyUnlock() {
	const open = isUnlocked();
	for (const fs of /** @type {NodeListOf<HTMLFieldSetElement>} */ (document.querySelectorAll("fieldset[data-gated]"))) fs.disabled = !open;
	unlockBar.classList.toggle("open", open);
	unlockForm.hidden = open;
	unlockState.textContent = open ? `Unlocked. ${fmtLeft(appState.unlockUntil - Date.now())} left.` : "Locked. Enter your app token to change keys, servers, hosts or secrets.";
	if (unlockChip) {
		unlockChip.textContent = open ? `Unlocked ${fmtLeft(appState.unlockUntil - Date.now())}` : "Locked";
		unlockChip.classList.toggle("open", open);
	}
	// Row buttons outside the fieldsets depend on the unlock too: refresh them when it opens or closes.
	if (open !== appState.unlockWasOpen && appState.ws?.readyState === 1) {
		sendMsg({ type: "mcp.list" });
		sendMsg({ type: "portal.status" });
	}
	appState.unlockWasOpen = open;
}
setInterval(() => {
	if (!appState.unlockUntil) return;
	if (isUnlocked()) applyUnlock();
	else setUnlockLeft(0);
}, 1000);
unlockForm.onsubmit = (e) => {
	e.preventDefault();
	const token = unlockTokenInput.value;
	unlockTokenInput.value = "";
	formStatus(unlockMsg, "Checking…", "info");
	void wsRequester.request({ type: "secrets.reauth", token }).catch(reportSaveError);
};

// Settings sections: one panel shown at a time, chosen from the left column.
// Scoped to buttons with a data-section: #logout also sits in the nav, and its own handler must not be overwritten here.
function showSettingsSection(name) {
	for (const b of settingsNav) b.classList.toggle("active", b.dataset.section === name);
	// aria-current mirrors the final .active state once the per-folder adjustments below settle.
	// Per-folder nav buttons (Card 4C, generated by syncFolderNav): the current folder's button
	// is the active one for the Folders section, instead of the generic Folders button.
	for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(".settings-nav button[data-folder]"))) b.classList.toggle("active", name === "folders" && b.dataset.folder === appState.wsFolder);
	if (name === "folders" && appState.wsFolder) for (const b of settingsNav) if (b.dataset.section === "folders" && !b.dataset.folder) b.classList.remove("active");
	for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(".settings-nav button[data-section], .settings-nav button[data-folder]"))) {
		if (b.classList.contains("active")) b.setAttribute("aria-current", "page");
		else b.removeAttribute("aria-current");
	}
	for (const p of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(".settings-panel"))) p.hidden = p.dataset.panel !== name;
	unlockBar.hidden = !gatedSettingsSections.has(name);
	unlockChip.setAttribute("aria-expanded", String(!unlockBar.hidden));
}
for (const b of settingsNav) b.onclick = () => showSettingsSection(b.dataset.section);

// About lives in Settings as its own section (nav button data-section="about"); no separate dialog wiring needed.

// Home Assistant voice keys (in the global settings dialog). The plain key appears once, in voicenew.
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
			void wsRequester.request({ type: "api-key.revoke", id: k.id }).catch(reportSaveError);
		};
		li.append(text, revoke);
		voiceKeys.appendChild(li);
	}
}
voiceForm.onsubmit = (e) => {
	e.preventDefault();
	formStatus(voiceMsg, "Creating…", "info");
	void wsRequester.request({ type: "api-key.create", label: voiceLabel.value }).catch(reportSaveError);
};
document.getElementById("voicecopy").onclick = () => {
	voiceKey.select();
	navigator.clipboard?.writeText(voiceKey.value).then(() => formStatus(voiceMsg, "Copied.", "ok"), () => formStatus(voiceMsg, "Select the key and copy it.", "warn"));
};
document.getElementById("voicehide").onclick = () => {
	voiceKey.value = "";
	voiceNew.hidden = true;
};
// Closing Settings with unsaved folder-form edits asks first (the folder forms carry the
// dirty tracking + Discard button below); confirming discards by reloading the folder
// from the server, so reopened Settings do not resurrect the abandoned edits.
function wsFormsDirty() {
	return appState.wsFormSnapshot !== null && wsFormValues() !== appState.wsFormSnapshot;
}
async function closeSettingsWithDirtyGuard() {
	if (!wsFormsDirty()) { globalDlg.close(); return; }
	if (!(await confirmAction({ title: "Discard unsaved folder changes?", body: "The folder settings you edited have not been saved. Closing Settings now discards those edits.", confirmLabel: "Discard changes", danger: true }))) return;
	if (appState.wsFolder) loadWorkspace(appState.wsFolder);
	globalDlg.close();
}
globalDlg.addEventListener("cancel", (e) => {
	if (!wsFormsDirty()) return; // clean: native Escape close proceeds
	e.preventDefault(); // dirty: the guard above decides (confirm or stay open)
	void closeSettingsWithDirtyGuard();
});
document.getElementById("globalclose").onclick = () => void closeSettingsWithDirtyGuard();

// Folder (workspace) settings: the Folders panel inside Settings, one /workspace/<folder> at a
// time via the per-folder nav buttons (their state is declared near the top of this file; see there).
wsModel.onchange = () => updateProviderCaption(wsModel, "wsmodelprovider");
function updateAgentsCount() {
	if (wsAgentsCount) wsAgentsCount.textContent = agentsCountText(wsAgents.value);
}
wsAgents.addEventListener("input", updateAgentsCount);
// Card 4B: sticky dirty tracking for the folder forms. Snapshot = JSON of [field name, value, checked]
// for inputs/selects/textareas in #wscfgform/#wsagentsform, taken at fill time (showWorkspace /
// showWorkspaceAgents re-snapshot, which clears dirty). One delegated listener on #wsfolderbody
// recomputes dirty -> #wsfooter.dirty + #wsdiscard; Discard reloads from the server (no new message).
function wsFormValues() {
	return JSON.stringify([.../** @type {NodeListOf<HTMLElement & { name: string; value: string; checked?: boolean }>} */ (document.querySelectorAll("#wscfgform input, #wscfgform select, #wscfgform textarea, #wsagentsform input, #wsagentsform select, #wsagentsform textarea"))].map((el) => [el.name || el.id, el.value, el.checked]));
}
function updateWsDirty() {
	const dirty = wsFormsDirty();
	wsFooter.classList.toggle("dirty", dirty);
	wsDiscard.hidden = !dirty;
}
function snapshotWsForms() {
	appState.wsFormSnapshot = wsFormValues();
	updateWsDirty();
}
wsFolderBody.addEventListener("input", updateWsDirty);
wsFolderBody.addEventListener("change", updateWsDirty);
wsDiscard.onclick = () => { if (appState.wsFolder) loadWorkspace(appState.wsFolder); };
function loadWorkspace(folder) {
	appState.wsFolder = folder;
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
	void wsRequester.request({ type: "workspace.get", folder }).catch(reportSaveError);
	void wsRequester.request({ type: "workspace.agents-get", folder }).catch(reportSaveError);
}
function openWorkspace(folder) {
	openSettings();
	showSettingsSection("folders");
	syncFolderNav();
	if (settingsFolderOptions(appState.lastGroups).includes(folder)) {
		appState.wsFolder = folder;
		loadWorkspace(folder);
		syncFolderNav();
	} else {
		appState.wsFolder = null;
		wsFolderBody.hidden = true;
		wsFolderEmpty.hidden = false;
		syncFolderNav();
	}
	document.querySelector(".settings-panels").scrollTop = 0;
	[.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(".settings-nav button[data-folder]"))].find((b) => b.dataset.folder === folder)?.focus();
}
// Folder file browser (FOLDER-FILES): lists one directory of a chat folder, downloads files from it and
// uploads into the directory being viewed. The server endpoints are GET /folder-files (+ /download);
// uploads reuse POST /upload with x-relative-path=<current dir>/<name> via uploadFile.
const ffPanel = document.getElementById("folderfiles");
const ffState = { folder: "", chat: null, path: "" };
function ffChatIdOf(entry) { const c = Array.isArray(entry) ? entry[0] : entry; return c && typeof c === "object" && "id" in c ? c.id : null; }
function ffQuery() { return ffState.chat !== null && ffState.chat !== "" ? "chat=" + encodeURIComponent(ffState.chat) : "folder=" + encodeURIComponent(ffState.folder); }
function ffSize(n) {
	if (n < 1024) return n + " B";
	if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KiB";
	if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MiB";
	return (n / (1024 * 1024 * 1024)).toFixed(2) + " GiB";
}
function openFolderFiles(folder, chatId) {
	ffState.folder = folder || "";
	ffState.chat = chatId ?? null;
	ffState.path = "";
	ffPanel.hidden = false;
	document.getElementById("ff-title").textContent = "Files \u2014 /workspace/" + ffState.folder;
	void loadFolderFiles();
	document.getElementById("ff-close").focus();
}
function ffSetStatus(text) { document.getElementById("ff-status").textContent = text; }
function ffUploadBlockReason() {
	const segs = ffState.path ? ffState.path.split("/") : [];
	if (segs.length > 7) return "Uploads only work in the folder root or up to 7 levels deep; this folder is deeper. Downloading still works here.";
	for (const seg of segs) {
		if (!/^[A-Za-z0-9._()+ -]+$/.test(seg) || seg.length > 100 || seg !== seg.replace(/^[. ]+/, "").trim()) return "Uploads cannot go into a folder whose name contains characters uploads cannot use (" + seg + "); downloading still works here.";
	}
	return "";
}
function ffFocusFolderButton() {
	try { (/** @type {HTMLElement | null} */ (document.querySelector('[data-focus-key="more:' + CSS.escape(ffState.folder) + ']')))?.focus(); } catch { /* odd folder name: leave focus where it is */ }
}
let ffLoadSeq = 0;
async function loadFolderFiles() {
	const seq = ++ffLoadSeq;
	ffSetStatus("Loading\u2026");
	try {
		const r = await fetch("/folder-files?" + ffQuery() + "&path=" + encodeURIComponent(ffState.path));
		const data = await r.json().catch(() => ({ ok: false, error: "Could not load the folder." }));
		if (seq !== ffLoadSeq) return;
		if (!data.ok) throw new Error(data.error || "Could not load the folder.");
		document.getElementById("ff-path").textContent = "/workspace/" + data.folder + (data.path ? "/" + data.path : "");
		(/** @type {HTMLButtonElement} */ (document.getElementById("ff-up"))).disabled = !data.path;
		const list = document.getElementById("ff-list");
		const hadFocus = list.contains(document.activeElement);
		list.replaceChildren();
		for (const entry of data.entries) {
			const li = document.createElement("li");
			if (entry.kind === "directory") {
				const b = document.createElement("button");
				b.type = "button";
				b.className = "ff-name";
				b.textContent = entry.name + "/";
				b.onclick = () => { ffState.path = ffState.path ? ffState.path + "/" + entry.name : entry.name; void loadFolderFiles(); };
				li.append(b);
			} else if (entry.kind === "file") {
				const a = document.createElement("a");
				a.className = "ff-name";
				a.textContent = entry.name;
				a.href = "/folder-files/download?" + ffQuery() + "&path=" + encodeURIComponent(ffState.path ? ffState.path + "/" + entry.name : entry.name);
				a.setAttribute("download", entry.name);
				li.append(a);
				const sz = document.createElement("span");
				sz.className = "folderfiles-size";
				sz.textContent = ffSize(entry.size);
				li.append(sz);
			} else {
				const s = document.createElement("span");
				s.className = "ff-name";
				s.textContent = entry.name + " (link)";
				li.append(s);
			}
			list.append(li);
		}
		ffSetStatus(data.entries.length === 1000 ? "1000+ item(s) (showing the first 1000)" : data.entries.length ? data.entries.length + " item(s)" : "This folder is empty.");
		if (hadFocus) (/** @type {HTMLElement | null} */ (list.querySelector("button, a")))?.focus();
	} catch (e) {
		if (seq !== ffLoadSeq) return;
		ffSetStatus(e instanceof Error ? e.message : String(e));
	}
}
document.getElementById("ff-close").onclick = () => { ffPanel.hidden = true; ffFocusFolderButton(); };
document.getElementById("ff-up").onclick = () => { ffState.path = ffState.path.split("/").slice(0, -1).join("/"); void loadFolderFiles(); };
document.getElementById("ff-upload").onclick = () => document.getElementById("ff-input").click();
document.getElementById("ff-input").onchange = async (e) => {
	const files = Array.from((/** @type {HTMLInputElement} */ (e.target)).files || []);
	(/** @type {HTMLInputElement} */ (e.target)).value = "";
	if (!files.length) return;
	const blocked = ffUploadBlockReason();
	if (blocked) { ffSetStatus(blocked); return; }
	let saved = 0;
	const failed = [];
	let firstError = "";
	for (const file of files) {
		const rel = ffState.path ? ffState.path + "/" + file.name : file.name;
		const res = await uploadFile(file, ffQuery(), rel);
		if (res.ok) saved++; else { failed.push(file.name); if (!firstError) firstError = res.error || "Upload failed."; }
	}
	const msg = "Uploaded " + saved + " file(s)." + (failed.length ? " Failed: " + failed.join(", ") + (firstError ? " (" + firstError + ")" : "") : "");
	await loadFolderFiles();
	ffSetStatus(msg);
};
ffPanel.addEventListener("keydown", (e) => { if (e.key === "Escape") { ffPanel.hidden = true; ffFocusFolderButton(); } });

function fillWsModels() {
	fillModelSelect(wsModel, appState.current?.models ?? [], "Use global");
}
function showWorkspace(msg) {
	if (msg.folder !== appState.wsFolder) return;
	const cfg = msg.config ?? {};
	fillWsModels();
	wsModel.value = cfg.modelId ? `${cfg.provider ?? appState.current?.settings?.provider ?? "anthropic"}:${cfg.modelId}` : "";
	updateProviderCaption(wsModel, "wsmodelprovider");
	fillThinkingSelect(wsThinking, undefined, "Use global");
	wsThinking.value = cfg.thinkingLevel ?? "";
	wsLimit.value = cfg.contextLimit ?? "";
	wsMaxTurns.value = cfg.maxTurns ?? "";
	wsLimit.placeholder = appState.current ? `Use global (${appState.current.settings.contextLimit})` : "Use global";
	wsMaxTurns.placeholder = appState.current ? `Use global (${appState.current.settings.maxTurns})` : "Use global";
	wsVoice.checked = cfg.voiceTools === true;
	wsScope.value = msg.scope ?? cfg.scope ?? "folder";
	wsInternet.checked = (msg.internet ?? cfg.internet) === true;
	wsPushAllow.checked = cfg.pushWithoutAsking === true;
	appState.wsMcpNames = msg.mcp.map((s) => s.name);
	wsMcp.textContent = "";
	if (appState.wsMcpNames.length === 0) wsMcp.textContent = "No MCP servers configured.";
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
	if (!appState.wsFolder) return;
	const folder = appState.wsFolder;
	if (!(await confirmAction({ title: `Delete folder "${folder}"?`, body: "The folder and its files are deleted permanently. Its chats are hidden; their history is kept on the server.", confirmLabel: "Delete folder", danger: true, typeToConfirm: folder, inputLabel: `Type ${folder} to confirm` }))) return;
	formStatus(wsDeleteMsg, "Deleting…", "info");
	void wsRequester.request({ type: "folder.delete", folder }).catch(reportSaveError);
};
document.getElementById("wsrename").onclick = () => {
	if (!appState.wsFolder) return;
	const newFolder = wsNewName.value.trim();
	if (wsRenameMsg) formStatus(wsRenameMsg, "");
	if (!newFolder) { if (wsRenameMsg) formStatus(wsRenameMsg, "Type the new folder name first.", "warn"); return; }
	if (newFolder === appState.wsFolder) { if (wsRenameMsg) formStatus(wsRenameMsg, "That is already the folder's name.", "warn"); return; }
	if (wsRenameMsg) formStatus(wsRenameMsg, "Renaming…", "info");
	void wsRequester.request({ type: "folder.rename", folder: appState.wsFolder, newFolder }).catch(reportSaveError);
};
function showWorkspaceAgents(msg) {
	if (msg.folder !== appState.wsFolder) return;
	wsAgents.value = msg.found ? msg.text : "";
	updateAgentsCount();
	formStatus(wsAgentsMsg, msg.found ? "" : "No AGENTS.md in this folder yet.", msg.found ? "info" : "warn");
	snapshotWsForms();
}
document.getElementById("wsclose").onclick = () => void closeSettingsWithDirtyGuard();
document.getElementById("wssaveall").onclick = () => {
	(/** @type {HTMLFormElement} */ (document.getElementById("wscfgform"))).requestSubmit();
	(/** @type {HTMLFormElement} */ (document.getElementById("wsagentsform"))).requestSubmit();
};
document.getElementById("wscfgform").onsubmit = (e) => {
	e.preventDefault();
	// Saves an allowlist (enabledMcp) and clears the legacy disabledMcp list.
	const enabledMcp = [.../** @type {NodeListOf<HTMLInputElement>} */ (wsMcp.querySelectorAll("input[type=checkbox]"))].filter((b) => b.checked).map((b) => b.value);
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
	};
	formStatus(wsCfgMsg, "Saving…", "info");
	void wsRequester.request({ type: "workspace.set-config", folder: appState.wsFolder, config }).catch(reportSaveError);
};
document.getElementById("wsagentsform").onsubmit = (e) => {
	e.preventDefault();
	formStatus(wsAgentsMsg, "Saving…", "info");
	void wsRequester.request({ type: "workspace.agents-save", folder: appState.wsFolder, text: wsAgents.value }).catch(reportSaveError);
};
function renderTtsSampleStatus(meta) {
	if (!ttsSampleStatus) return;
	if (!meta) ttsSampleStatus.textContent = "No voice sample saved.";
	else ttsSampleStatus.textContent = "Voice sample: " + meta.fileName + " (" + meta.ext + ", " + meta.bytes + " bytes) - " + (meta.enrolled ? "enrolled on the TTS server." : "saved, not enrolled yet (save the Voice server settings to enrol it).");
	if (ttsSampleDeleteBtn) (/** @type {HTMLButtonElement} */ (ttsSampleDeleteBtn)).disabled = !meta;
}
let ttsProbeSeq = 0;
async function probeTtsModelList() {
	if (!ttsModelPick) return;
	const seq = ++ttsProbeSeq;
	try {
		const res = await fetch("/tts-models");
		if (!res.ok) { if (seq === ttsProbeSeq && ttsModelHint) ttsModelHint.textContent = "Could not reach the TTS server; showing saved/default models."; return; }
		const data = await res.json();
		if (seq !== ttsProbeSeq) return;
		const models = Array.isArray(data?.models) ? data.models.filter((m) => typeof m === "string" && m) : [];
		const current = ttsModelInput ? ttsModelInput.value : "";
		if (current && !models.includes(current)) models.unshift(current);
		ttsModelPick.replaceChildren();
		for (const id of models) { const opt = document.createElement("option"); opt.value = id; opt.textContent = id; ttsModelPick.append(opt); }
		const custom = document.createElement("option"); custom.value = ""; custom.textContent = "Custom…"; ttsModelPick.append(custom);
		ttsModelPick.value = models.includes(current) ? current : "";
		if (ttsModelHint) ttsModelHint.textContent = data?.reachable ? "" : (typeof data?.notice === "string" && data.notice ? data.notice : "Could not reach the TTS server; showing saved/default models.");
	} catch {
		if (seq === ttsProbeSeq && ttsModelHint) ttsModelHint.textContent = "Could not reach the TTS server; showing saved/default models.";
	}
}
if (ttsModelPick) ttsModelPick.onchange = () => { if (ttsModelPick.value && ttsModelInput) ttsModelInput.value = ttsModelPick.value; };
function showSettings(msg) {
	const previousTtsEmotion = appState.current?.ttsEmotion;
	const previousTtsModel = appState.current?.ttsModel;
	const previousSampleJson = JSON.stringify(appState.current?.ttsVoiceSample ?? null);
	appState.current = msg;
	// A changed Voice style drops the replay cache at once (the speechCacheKey check would refuse a
	// wrong-emotion replay regardless); an unchanged echo keeps instant replay.
	if ((previousTtsEmotion !== undefined && msg.ttsEmotion !== undefined && previousTtsEmotion !== msg.ttsEmotion) || (previousTtsModel !== undefined && msg.ttsModel !== undefined && previousTtsModel !== msg.ttsModel) || previousSampleJson !== JSON.stringify(msg.ttsVoiceSample ?? null)) { appState.cachedSpeech = null; appState.cachedSpeechKey = ""; }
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
	if (msg.githubRepos !== undefined) renderGithubRepos(msg.githubRepos);
	if (msg.ttsUrl !== undefined && document.activeElement !== ttsUrlInput) ttsUrlInput.value = msg.ttsUrl;
	if (msg.sttUrl !== undefined && document.activeElement !== sttUrlInput) sttUrlInput.value = msg.sttUrl;
	if (msg.ttsEmotion !== undefined && ttsEmotionSelect && document.activeElement !== ttsEmotionSelect) ttsEmotionSelect.value = msg.ttsEmotion;
	if (msg.ttsModel !== undefined && ttsModelInput && document.activeElement !== ttsModelInput) ttsModelInput.value = msg.ttsModel;
	if (msg.ttsModel !== undefined) void probeTtsModelList();
	if (msg.ttsVoiceSample !== undefined || msg.hasTtsVoiceSample !== undefined) renderTtsSampleStatus(msg.ttsVoiceSample ?? null);
	fillModelSelect(modelSelect, msg.models);
	renderCustomProviders(msg.customProviders ?? []);
	fillModelSelect(reviewerSelect, msg.models, "Reviewer: same as chat");
	fillModelSelect(chatModelSelect, msg.models, "Use default");
	showChatModel(appState.lastChatModel);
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
	lanAllowInput.value = msg.settings.lanAllowCidrs ?? "";
	formStatus(settingsMsg, "Saved.", "ok");
}
modelSelect.onchange = () => {
	updateProviderCaption(modelSelect, "modelprovider");
	const _info = appState.current?.models.find((x) => x.id === parseModelValue(modelSelect.value).modelId && (x.provider ?? "anthropic") === parseModelValue(modelSelect.value).provider);
	fillThinkingSelect(thinkingSelect, _info?.thinkingLevels, undefined);
	if (thinkingSelect.selectedOptions[0]?.disabled) thinkingSelect.value = "off";
	const parsed = parseModelValue(modelSelect.value);
	const m = appState.current?.models.find((x) => x.id === parsed.modelId && (x.provider ?? "anthropic") === parsed.provider);
	if (m) limitInput.value = String(m.contextWindow - 16384);
	formStatus(settingsMsg, "Not applied yet.", "warn");
};
limitInput.oninput = () => (formStatus(settingsMsg, "Not applied yet.", "warn"));
maxTurnsInput.oninput = () => (formStatus(settingsMsg, "Not applied yet.", "warn"));
maxSubagentsInput.oninput = () => (formStatus(settingsMsg, "Not applied yet.", "warn"));
lanAllowInput.oninput = () => (formStatus(settingsMsg, "Not applied yet.", "warn"));
document.getElementById("instrform").onsubmit = (e) => {
	e.preventDefault();
	formStatus(instrMsg, "Saving…", "info");
	void wsRequester.request({ type: "settings.chat-instructions", text: instrText.value }).catch(reportSaveError);
};
// Schedules for this chat (PLAN SE1). The server broadcasts the full list; this chat's rows are filtered by openId.
function schedKindRows() {
	const kind = schedKind.value;
	document.getElementById("sched-every-row").hidden = kind !== "every";
	for (const row of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(".sched-when-row"))) row.hidden = kind === "every";
	for (const row of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(".sched-wd-row"))) row.hidden = kind !== "weekly";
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
	const mine = (Array.isArray(list) ? list : []).filter((s) => String(s.chatId) === String(appState.openId));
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
			b.onclick = () => void wsRequester.request({ type, id: s.id }).catch(reportSaveError);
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
		const mins = Math.max(1, Math.floor(Number((/** @type {HTMLInputElement} */ (document.getElementById("schedminutes"))).value) || 0));
		timing = { kind: "every", everySeconds: mins * 60 };
	} else {
		const time = (/** @type {HTMLInputElement} */ (document.getElementById("schedtime"))).value || "09:00";
		const timeZone = (/** @type {HTMLInputElement} */ (document.getElementById("schedtz"))).value.trim() || localTz;
		if (kind === "daily") timing = { kind: "daily", time, timeZone };
		else {
			const weekdays = [.../** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll(".schedwd:checked"))].map((c) => Number(c.value));
			if (weekdays.length === 0) { formStatus(schedMsg, "Pick at least one day.", "warn"); return; }
			timing = { kind: "weekly", time, timeZone, weekdays };
		}
	}
	formStatus(schedMsg, "Adding…", "info");
	// Clear the prompt only once the server accepts it, and only if the person has not
	// typed something new since; a failed add keeps the text so nothing is lost.
	void wsRequester.request({ type: "schedule.add", content, timing, chatId: appState.openId }).then(() => {
		if (schedText.value.trim() === content) schedText.value = "";
		formStatus(schedMsg, "");
	}).catch((err) => {
		if (!(err && typeof err === "object" && /** @type {{ serverReported?: unknown }} */ (err).serverReported)) formStatus(schedMsg, err instanceof Error && err.message ? err.message : "Request failed. Please try again.", "error");
	});
};
gitRemoteForm.onsubmit = (e) => {
	e.preventDefault();
	formStatus(gitRemoteMsg, "Saving…", "info");
	gitRemoteInput.blur();
	void wsRequester.request({ type: "settings.git-remote", url: gitRemoteInput.value }).catch(reportSaveError);
};
// Voice server addresses (GUI settings; AUDIO_TTS_URL/AUDIO_STT_URL, else the legacy AUDIO_URL, are only
// the defaults). The server answers with settings and voice status.
let audioSaveSeq = 0; // a stale failure must not clear the flag/status owned by a newer submit

document.getElementById("audioform").onsubmit = (e) => {
	e.preventDefault();
	appState.audioSaving = true;
	const seq = ++audioSaveSeq;
	formStatus(audioUrlMsg, "Saving…", "info");
	ttsUrlInput.blur();
	sttUrlInput.blur();
	if (ttsEmotionSelect) ttsEmotionSelect.blur();
	if (ttsModelInput) ttsModelInput.blur();
	void wsRequester.request({ type: "audio.url", ttsUrl: ttsUrlInput.value, sttUrl: sttUrlInput.value, ttsEmotion: ttsEmotionSelect ? ttsEmotionSelect.value : "", ttsModel: ttsModelInput ? ttsModelInput.value : "" }).catch((err) => {
		if (seq !== audioSaveSeq) return; // a newer submit owns the flag and status now
		// A transport failure produces no server reply to clear audioSaving (its result/error
		// branches do), so release the flag here or it eats the next unrelated error.
		appState.audioSaving = false;
		if (!(err && typeof err === "object" && /** @type {{ serverReported?: unknown }} */ (err).serverReported)) formStatus(audioUrlMsg, err instanceof Error && err.message ? err.message : "Request failed. Please try again.", "error");
	});
};
if (ttsSampleUploadBtn) ttsSampleUploadBtn.onclick = () => { void (async () => {
	const file = ttsSampleFile && ttsSampleFile.files ? ttsSampleFile.files[0] : null;
	if (!file) { formStatus(ttsSampleMsg, "Choose a voice sample file first.", "warn"); return; }
	formStatus(ttsSampleMsg, "Uploading...", "info");
	try {
		const res = await fetch("/voice-sample", { method: "POST", headers: { "x-file-name": encodeURIComponent(file.name) }, body: file });
		const data = await res.json().catch(() => ({}));
		if (!res.ok || !data.ok) { formStatus(ttsSampleMsg, data.error || "Upload failed.", "error"); return; }
		if (appState.current) { appState.current.ttsVoiceSample = data.ttsVoiceSample ?? null; appState.current.hasTtsVoiceSample = true; }
		appState.cachedSpeech = null; appState.cachedSpeechKey = "";
		renderTtsSampleStatus(data.ttsVoiceSample ?? null);
		formStatus(ttsSampleMsg, data.notice || "Voice sample saved.", data.ttsVoiceSample && data.ttsVoiceSample.enrolled ? "ok" : "warn");
	} catch { formStatus(ttsSampleMsg, "Upload failed. Please try again.", "error"); }
})(); };
if (ttsSampleDeleteBtn) ttsSampleDeleteBtn.onclick = () => { void (async () => {
	formStatus(ttsSampleMsg, "Removing...", "info");
	try {
		const res = await fetch("/voice-sample", { method: "DELETE" });
		const data = await res.json().catch(() => ({}));
		if (!res.ok || !data.ok) { formStatus(ttsSampleMsg, data.error || "Remove failed.", "error"); return; }
		if (appState.current) { appState.current.ttsVoiceSample = null; appState.current.hasTtsVoiceSample = false; }
		appState.cachedSpeech = null; appState.cachedSpeechKey = "";
		renderTtsSampleStatus(null);
		formStatus(ttsSampleMsg, "Voice sample removed.", "ok");
	} catch { formStatus(ttsSampleMsg, "Remove failed. Please try again.", "error"); }
})(); };
document.getElementById("settings").onsubmit = (e) => {
	e.preventDefault();
	formStatus(settingsMsg, "Applying…", "info");
	const parsed = parseModelValue(modelSelect.value);
	void wsRequester.request({ type: "settings.set", provider: parsed.provider, modelId: parsed.modelId, thinkingLevel: thinkingSelect.value, contextLimit: Number(limitInput.value), maxTurns: Number(maxTurnsInput.value), maxSubagents: Number(maxSubagentsInput.value), lanAllowCidrs: lanAllowInput.value.trim() }).catch(reportSaveError);
};

// Anthropic key from the browser. The server never sends the key back, only where it comes from and its last four characters.
function renderCustomProviders(defs) {
	const list = customProvList;
	if (!list) return;
	list.textContent = "";
	if (!defs || defs.length === 0) { list.textContent = "No custom providers yet."; return; }
	for (const def of defs) {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "btn";
		btn.textContent = def.id + " \u2014 " + def.baseUrl + " (" + def.models.length + " model" + (def.models.length === 1 ? "" : "s") + ")" + (def.hasKey ? " \u00b7 key saved" : "");
		btn.onclick = () => {
			if (customProvId) customProvId.value = def.id;
			if (customProvName) customProvName.value = def.name ?? "";
			if (customProvBaseUrl) customProvBaseUrl.value = def.baseUrl;
			if (customProvModels) customProvModels.value = def.models.join("\n");
			if (customProvContext) customProvContext.value = def.contextWindow ?? "";
			if (customProvMaxTokens) customProvMaxTokens.value = def.maxTokens ?? "";
			if (customProvKey) customProvKey.value = "";
			formStatus(customProvMsg, "", "info");
		};
		list.appendChild(btn);
		list.appendChild(document.createElement("br"));
	}
}
function showKey(info, providers) {
	// Server sends { type:"auth", anthropic, providers }. Older shape: only anthropic.
	if (providers) appState.keyProviders = providers;
	const currentInfo = providers?.[appState.keyProvider] ?? info;
	const label = { browser: `entered in browser (${currentInfo.hint ?? ""})`, secret: "Docker secret", none: "none set" }[currentInfo.source] ?? currentInfo.source;
	keySource.textContent = label;
	keyClear.disabled = currentInfo.source !== "browser";
	formStatus(keyMsg, "");
	const sel = /** @type {HTMLSelectElement | null} */ (document.getElementById("keyprovider"));
	if (sel) {
		sel.value = appState.keyProvider;
		sel.onchange = () => { appState.keyProvider = sel.value; keyInput.placeholder = { anthropic: "sk-ant-…", openai: "sk-…", meta: "Meta API key…" }[appState.keyProvider] ?? "API key…"; showKey(currentInfo, appState.keyProviders); };
	}
}
document.getElementById("keyform").onsubmit = (e) => {
	e.preventDefault();
	const key = keyInput.value.trim();
	if (!key) return formStatus(keyMsg, "Enter a key first.", "warn");
	formStatus(keyMsg, "Saving…", "info");
	void wsRequester.request({ type: "auth.set", key, provider: appState.keyProvider }).catch(reportSaveError);
	keyInput.value = "";
};
keyClear.onclick = async () => {
	const provider = appState.keyProvider;
	if (!(await confirmAction({ title: "Remove the browser key?", body: "The browser-entered key is removed. The Docker secret is used again if one is set.", confirmLabel: "Remove key", danger: true }))) return;
	void wsRequester.request({ type: "auth.clear", provider }).catch(reportSaveError);
};
function customProvPayloadBase() {
	return {
		id: customProvId?.value.trim() ?? "",
		name: customProvName?.value.trim() ?? "",
		baseUrl: customProvBaseUrl?.value.trim() ?? "",
		key: customProvKey?.value.trim() ?? "",
	};
}
document.getElementById("customprovform").onsubmit = (e) => {
	e.preventDefault();
	const base = customProvPayloadBase();
	const models = (customProvModels?.value ?? "").split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
	const payload = { type: "providers.set", id: base.id, baseUrl: base.baseUrl, models };
	if (base.name) payload.name = base.name;
	const ctxText = customProvContext?.value.trim() ?? "";
	if (ctxText) payload.contextWindow = Number(ctxText);
	const maxText = customProvMaxTokens?.value.trim() ?? "";
	if (maxText) payload.maxTokens = Number(maxText);
	if (base.key) payload.apiKey = base.key;
	formStatus(customProvMsg, "Saving\u2026", "info");
	void wsRequester.request(payload).then(() => { if (customProvKey) customProvKey.value = ""; formStatus(customProvMsg, "Saved.", "ok"); }).catch(reportSaveError);
};
const customProvTestBtn = document.getElementById("customprov-test");
if (customProvTestBtn) customProvTestBtn.onclick = async () => {
	const base = customProvPayloadBase();
	const payload = { type: "providers.test", baseUrl: base.baseUrl };
	if (base.id) payload.id = base.id;
	if (base.key) payload.apiKey = base.key;
	formStatus(customProvMsg, "Testing\u2026", "info");
	try {
		const reply = await wsRequester.request(payload);
		if (reply.ok) {
			const modelsFound = Array.isArray(reply.models) ? reply.models : [];
			formStatus(customProvMsg, "Connected \u2014 " + modelsFound.length + " model(s) found.", "ok");
			if (customProvModels && !customProvModels.value.trim()) customProvModels.value = modelsFound.join("\n");
		} else {
			formStatus(customProvMsg, String(reply.error ?? "Test failed."), "warn");
		}
	} catch (err) { reportSaveError(err); }
};
const customProvRemoveBtn = document.getElementById("customprov-remove");
if (customProvRemoveBtn) customProvRemoveBtn.onclick = async () => {
	const id = customProvId?.value.trim() ?? "";
	if (!id) return formStatus(customProvMsg, "Enter a provider id first.", "warn");
	if (!(await confirmAction({ title: "Remove custom provider?", body: "The provider definition and its saved key are removed. Chats using its models fall back to the default model.", confirmLabel: "Remove provider", danger: true }))) return;
	formStatus(customProvMsg, "Removing\u2026", "info");
	void wsRequester.request({ type: "providers.remove", id }).then(() => {
		if (customProvId) customProvId.value = "";
		if (customProvName) customProvName.value = "";
		if (customProvBaseUrl) customProvBaseUrl.value = "";
		if (customProvModels) customProvModels.value = "";
		if (customProvContext) customProvContext.value = "";
		if (customProvMaxTokens) customProvMaxTokens.value = "";
		if (customProvKey) customProvKey.value = "";
		formStatus(customProvMsg, "Removed.", "ok");
	}).catch(reportSaveError);
};
const customProvClearBtn = document.getElementById("customprov-clearkey");
if (customProvClearBtn) customProvClearBtn.onclick = async () => {
	const id = customProvId?.value.trim() ?? "";
	if (!id) return formStatus(customProvMsg, "Enter a provider id first.", "warn");
	if (!(await confirmAction({ title: "Clear custom provider key?", body: "The saved key for this provider is removed. The provider definition stays.", confirmLabel: "Clear key", danger: true }))) return;
	formStatus(customProvMsg, "Clearing\u2026", "info");
	void wsRequester.request({ type: "auth.clear", provider: id }).then(() => { if (customProvKey) customProvKey.value = ""; formStatus(customProvMsg, "Key cleared.", "ok"); }).catch(reportSaveError);
};

// Secrets panel. Names and times only; the server never sends a value. Every change needs a recent app-token check.
// ── Remote machines (SSH in the app) ─────────────────────────────────────────
function portalSend(payload) { void wsRequester.request(payload).catch(reportSaveError); }
document.getElementById("portalkeygen").onclick = async () => {
	const replacing = document.getElementById("portalpub").textContent !== "";
	if (replacing && !(await confirmAction({ title: "Replace SSH key?", body: "Every host that trusts the old key stops accepting the app's key until its authorized_keys is updated.", confirmLabel: "Replace key", danger: true }))) return;
	formStatus(portalMsg, "Creating key…", "info");
	portalSend({ type: "portal.keygen", replace: replacing });
};
document.getElementById("portalreplace").onclick = () => document.getElementById("portalkeygen").click();
document.getElementById("portalscanform").onsubmit = (e) => {
	e.preventDefault();
	const host = (/** @type {HTMLInputElement} */ (document.getElementById("portalscanhost"))).value.trim();
	const port = Number((/** @type {HTMLInputElement} */ (document.getElementById("portalscanport"))).value.trim() || "22");
	formStatus(portalMsg, "Scanning…", "info");
	portalSend({ type: "portal.scan", host, port });
};
document.getElementById("portaladdform").onsubmit = (e) => {
	e.preventDefault();
	if (!appState.portalScan) return;
	portalSend({
		type: "portal.host-add", scanId: appState.portalScan.scanId,
		name: (/** @type {HTMLInputElement} */ (document.getElementById("portalname"))).value.trim(),
		user: (/** @type {HTMLInputElement} */ (document.getElementById("portaluser"))).value.trim(),
		confirmFingerprint: (/** @type {HTMLInputElement} */ (document.getElementById("portalconfirm"))).value.trim(),
	});
};
function showPortal(info) {
	// Any portal reply means the last add/remove/keygen finished, so the pending scan is no longer valid.
	appState.portalScan = null;
	portalAdd.hidden = true;
	const hasKey = info.keyPresent === true;
	document.getElementById("portalpub").textContent = info.publicKey || "(no key yet)";
	document.getElementById("portalfp").textContent = info.fingerprint || "";
	document.getElementById("portalkeygen").hidden = hasKey;
	(/** @type {HTMLButtonElement} */ (document.getElementById("portalkeygen"))).disabled = !info.reauthed;
	document.getElementById("portalreplace").hidden = !hasKey;
	(/** @type {HTMLButtonElement} */ (document.getElementById("portalreplace"))).disabled = !info.reauthed;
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
	(/** @type {HTMLButtonElement} */ (document.getElementById("portalscanform").querySelector("button"))).disabled = !hasKey;
	(/** @type {HTMLButtonElement} */ (document.getElementById("portaladdsubmit"))).disabled = !info.reauthed;
	if (!info.reauthed) formStatus(portalMsg, "Creating a key, scanning, adding or removing a host needs the app token. Unlock at the top of Settings.", "warn");
	else formStatus(portalMsg, "");
}
function showPortalScan(scan) {
	appState.portalScan = scan;
	portalAdd.hidden = false;
	document.getElementById("portalscanresult").textContent =
		`Host key of ${scan.host}${scan.port === 22 ? "" : ":" + scan.port} (${scan.keyType}): ${scan.fingerprint}. Compare with the server: run ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub on it. Type the fingerprint below only if it matches.`;
	(/** @type {HTMLInputElement} */ (document.getElementById("portalconfirm"))).value = "";
	formStatus(portalMsg, "");
}
function renderGrants(info) {
	grantList.replaceChildren();
	const saved = new Set((info.names || []).map((s) => s.name));
	// Grantable rows: the legacy default-remote key plus every paired secret, labeled by repo.
	const byName = new Map();
	const addEntry = (name, label) => byName.set(name, byName.has(name) ? `${byName.get(name)}, ${label}` : label);
	addEntry(GRANT_SECRET, `${GRANT_SECRET} (the Git remote)`);
	if (Array.isArray(info.githubRepos)) for (const p of info.githubRepos) addEntry(p.secret, `${p.secret} (${p.repo})`);
	const entries = [...byName.entries()].filter(([name]) => saved.has(name));
	grantsBox.hidden = !(info.available && entries.length);
	if (grantsBox.hidden) return;
	const granted = info.grants || {};
	for (const [name, label] of entries) {
		const head = document.createElement("li");
		head.className = "overline";
		head.textContent = `Folder access to ${label}`;
		grantList.append(head);
		for (const folder of info.folders || []) {
			const li = document.createElement("li");
			const box = document.createElement("input");
			box.type = "checkbox";
			box.checked = (granted[folder] || []).includes(name);
			box.disabled = !info.reauthed;
			box.onchange = () => {
				void wsRequester.request({ type: "secrets.grant", name, folder, on: box.checked }).catch(reportSaveError);
			};
			const rowLabel = document.createElement("label");
			rowLabel.append(box, " ", folder === "" ? "workspace root" : folder);
			li.append(rowLabel);
			grantList.append(li);
		}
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
			void wsRequester.request({ type: "secrets.remove", name: s.name }).catch(reportSaveError);
		};
		li.append(" ", del);
		secretsList.append(li);
	}
	secretsNote.textContent = info.reauthed ? "Unlocked. Changes allowed for a few minutes." : "Names and dates only. Changing a secret needs your app token.";
	formStatus(secretsMsg, "");
}
secretsForm.onsubmit = (e) => {
	e.preventDefault();
	const name = (/** @type {HTMLInputElement} */ (document.getElementById("secretname"))).value.trim();
	const value = (/** @type {HTMLInputElement} */ (document.getElementById("secretvalue"))).value;
	(/** @type {HTMLInputElement} */ (document.getElementById("secretvalue"))).value = "";
	formStatus(secretsMsg, "Saving…", "info");
	void wsRequester.request({ type: "secrets.set", name, value }).catch(reportSaveError);
};
const searchForm = document.getElementById("searchform");
const searchProviderEl = /** @type {HTMLSelectElement} */ (document.getElementById("searchprovider"));
const searchUrlEl = /** @type {HTMLInputElement} */ (document.getElementById("searchurl"));
const searchKeyEl = /** @type {HTMLInputElement} */ (document.getElementById("searchkey"));
const searchMsgEl = document.getElementById("searchmsg");
searchProviderEl.addEventListener("change", () => {
	searchUrlEl.style.display = searchProviderEl.value === "searxng" ? "" : "none";
});
searchForm.onsubmit = (e) => {
	e.preventDefault();
	const provider = searchProviderEl.value;
	const key = searchKeyEl.value.trim();
	if (key && !provider) {
		formStatus(searchMsgEl, "Pick a provider first — Automatic has no key.", "warn");
		return;
	}
	searchKeyEl.value = "";
	formStatus(searchMsgEl, "Saving…", "info");
	const baseUrl = provider === "searxng" ? searchUrlEl.value.trim() : "";
	const saveSettings = () => wsRequester.request({ type: "search.set", provider, baseUrl });
	if (key) void wsRequester.request({ type: "search.key", provider, key }).then(saveSettings).catch(reportSaveError);
	else void saveSettings().catch(reportSaveError);
};
document.getElementById("searchkeyclear").onclick = () => {
	const provider = searchProviderEl.value;
	if (!provider) {
		formStatus(searchMsgEl, "Pick a provider first.", "warn");
		return;
	}
	formStatus(searchMsgEl, "Clearing…", "info");
	void wsRequester.request({ type: "search.key-remove", provider }).catch(reportSaveError);
};

// MCP servers panel. Text is set with textContent only; server names and errors come from the server.
 // name of the server being edited, or null when adding
function setMcpEditing(name) {
	appState.mcpEditing = name;
	(/** @type {HTMLInputElement} */ (document.getElementById("mcpname"))).readOnly = !!name;
	document.getElementById("mcpsubmit").textContent = name ? "Save changes" : "Add server";
	document.getElementById("mcpcancel").hidden = !name;
	if (!name) {
		for (const id of ["mcpname", "mcptarget", "mcpargs", "mcpkey"]) (/** @type {HTMLInputElement} */ (document.getElementById(id))).value = "";
		(/** @type {HTMLInputElement} */ (document.getElementById("mcpinternet"))).checked = false;
	}
}
document.getElementById("mcpcancel").onclick = () => { setMcpEditing(null); formStatus(mcpMsg, ""); };
function editMcp(name) {
	const cfg = appState.mcpConfigs[name] ?? {};
	setMcpEditing(name);
	(/** @type {HTMLInputElement} */ (document.getElementById("mcpname"))).value = name;
	(/** @type {HTMLInputElement} */ (document.getElementById("mcptarget"))).value = cfg.url ?? cfg.command ?? "";
	(/** @type {HTMLInputElement} */ (document.getElementById("mcpargs"))).value = Array.isArray(cfg.args) ? cfg.args.join(" ") : "";
	(/** @type {HTMLInputElement} */ (document.getElementById("mcpinternet"))).checked = cfg.internet === true;
	// The saved key is never shown: the field starts blank, and a blank key keeps it.
	(/** @type {HTMLInputElement} */ (document.getElementById("mcpkey"))).value = "";
	formStatus(mcpMsg, "Editing. Headers and env are kept as they are; type an API key to replace the saved one.", "info");
	document.getElementById("mcptarget").focus();
}
function showMcp(info) {
	appState.mcpConfigs = info.configs ?? {};
	document.getElementById("mcpcount").textContent = info.servers.length ? `(${info.servers.length})` : "";
	mcpList.replaceChildren();
	for (const s of info.servers) {
		const li = document.createElement("li");
		const text = document.createElement("span");
		text.textContent = `${s.name} · ${s.kind} · ${s.toolCount} tool${s.toolCount === 1 ? "" : "s"} · `;
		const state = document.createElement("span");
		state.className = "status-chip state-" + s.state;
		state.textContent = s.state + (s.error ? `: ${s.error}` : "");
		if (appState.mcpConfigs[s.name]?.internet === true) text.textContent += "internet on · ";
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
		reconnect.onclick = () => void wsRequester.request({ type: "mcp.reconnect", name: s.name }).catch(reportSaveError);
		const remove = document.createElement("button");
		remove.type = "button";
		remove.className = "btn btn-sm btn-danger";
		remove.textContent = "Remove";
		remove.onclick = async () => {
			if (await confirmAction({ title: `Remove MCP server "${s.name}"?`, body: "The server entry is removed and the server is stopped.", confirmLabel: "Remove server", danger: true })) void wsRequester.request({ type: "mcp.remove", name: s.name }).catch(reportSaveError);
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
// Builds the mcpServers entry from the form, shared by Add/Save and Test connection.
// A typed API key replaces the saved credential (Authorization: Bearer <key> for a
// remote URL, env.API_KEY for a local program); a blank key keeps whatever headers/env
// editing already carries over, and the key field is never pre-filled. requireName is
// true for saving; testing only needs a target, so it falls back to the name "test".
function buildMcpFormConfig(requireName) {
	const name = (/** @type {HTMLInputElement} */ (document.getElementById("mcpname"))).value.trim();
	const target = (/** @type {HTMLInputElement} */ (document.getElementById("mcptarget"))).value.trim();
	const args = (/** @type {HTMLInputElement} */ (document.getElementById("mcpargs"))).value.trim();
	if ((!name && requireName) || !target) {
		formStatus(mcpMsg, requireName ? "Enter a name and a URL or program." : "Enter a URL or program to test.", "warn");
		return null;
	}
	const isUrl = /^https?:\/\//i.test(target);
	// When editing, keep the other fields (headers, env, flags) and replace only the target and arguments.
	const base = appState.mcpEditing ? { ...(appState.mcpConfigs[appState.mcpEditing] ?? {}) } : {};
	delete base.url; delete base.command; delete base.args; delete base.internet;
	const key = (/** @type {HTMLInputElement} */ (document.getElementById("mcpkey"))).value.trim();
	if (key) {
		if (isUrl) {
			const headers = base.headers && typeof base.headers === "object" && !Array.isArray(base.headers) ? { ...base.headers } : {};
			headers.Authorization = `Bearer ${key}`;
			base.headers = headers;
		} else {
			const env = base.env && typeof base.env === "object" && !Array.isArray(base.env) ? { ...base.env } : {};
			env.API_KEY = key;
			base.env = env;
		}
	}
	// Internet access applies to local programs only; it is stored per server in mcp.json.
	const internet = (/** @type {HTMLInputElement} */ (document.getElementById("mcpinternet"))).checked && !isUrl;
	const config = isUrl
		? { ...base, url: target }
		: { ...base, command: target, ...(args ? { args: args.split(/\s+/) } : {}), ...(internet ? { internet: true } : {}) };
	return { name: name || "test", config };
}
document.getElementById("mcpform").onsubmit = (e) => {
	e.preventDefault();
	const built = buildMcpFormConfig(true);
	if (!built) return;
	formStatus(mcpMsg, appState.mcpEditing ? "Saving\u2026" : "Connecting\u2026", "info");
	void wsRequester.request({ type: appState.mcpEditing ? "mcp.update" : "mcp.add", name: built.name, config: built.config }).catch(reportSaveError);
	if (appState.mcpEditing) setMcpEditing(null);
	else {
		for (const id of ["mcpname", "mcptarget", "mcpargs", "mcpkey"]) (/** @type {HTMLInputElement} */ (document.getElementById(id))).value = "";
		(/** @type {HTMLInputElement} */ (document.getElementById("mcpinternet"))).checked = false;
	}
};
// Test connection: asks the server to connect ephemerally and list tools, saving
// nothing. The mcp-test reply has no HANDLERS arm (protocol F3c exception); it is
// rendered here from the request promise only, or the status would render twice.
document.getElementById("mcptest").onclick = async () => {
	const built = buildMcpFormConfig(false);
	if (!built) return;
	const btn = /** @type {HTMLButtonElement} */ (document.getElementById("mcptest"));
	const label = btn.textContent;
	btn.disabled = true;
	btn.textContent = "Testing\u2026";
	formStatus(mcpMsg, "Testing connection\u2026", "info");
	try {
		const reply = /** @type {{ ok?: boolean; tools?: string[]; error?: string }} */ (await wsRequester.request({ type: "mcp.test", name: built.name, config: built.config }));
		if (reply.ok) {
			const tools = Array.isArray(reply.tools) ? reply.tools : [];
			const names = tools.slice(0, 8).join(", ");
			formStatus(mcpMsg, `Connected \u2014 ${tools.length} tool${tools.length === 1 ? "" : "s"}${names ? `: ${names}${tools.length > 8 ? "\u2026" : ""}` : ""}`, "ok");
		} else formStatus(mcpMsg, reply.error ? `Could not connect: ${reply.error}` : "Could not connect.", "warn");
	} catch (err) {
		formStatus(mcpMsg, err instanceof Error ? err.message : "Could not connect.", "warn");
	} finally {
		btn.disabled = false;
		btn.textContent = label;
	}
};
function renderGithubRepos(repos) {
	if (!githubReposList) return;
	githubReposList.replaceChildren();
	const list = Array.isArray(repos) ? repos : [];
	if (!list.length) {
		const li = document.createElement("li");
		li.className = "muted";
		li.textContent = "No repos paired yet \u2014 the Git remote uses github_repo_token.";
		githubReposList.append(li);
		return;
	}
	for (const p of list) {
		const li = document.createElement("li");
		const text = document.createElement("span");
		text.textContent = `${p.repo} uses ${p.secret}`;
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "btn btn-sm btn-danger";
		btn.textContent = "Unpair";
		btn.title = `Stop pairing ${p.repo} with ${p.secret}`;
		btn.onclick = () => {
			formStatus(githubPairMsg, "Unpairing\u2026", "info");
			void wsRequester.request({ type: "settings.github-unpair", repo: p.repo })
				.then(() => formStatus(githubPairMsg, `Unpaired ${p.repo}.`, "ok"))
				.catch((err) => formStatus(githubPairMsg, err instanceof Error ? err.message : "Could not unpair the repo.", "warn"));
		};
		li.append(text, " ", btn);
		githubReposList.append(li);
	}
}
if (githubPairForm) githubPairForm.onsubmit = (e) => {
	e.preventDefault();
	const repo = (githubPairRepo?.value || "").trim();
	const secret = (githubPairSecret?.value || "").trim();
	if (!repo || !secret) { formStatus(githubPairMsg, "Enter a repo and a saved secret name.", "warn"); return; }
	formStatus(githubPairMsg, "Pairing\u2026", "info");
	void wsRequester.request({ type: "settings.github-pair", repo, secret })
		.then(() => {
			if (githubPairRepo) githubPairRepo.value = "";
			if (githubPairSecret) githubPairSecret.value = "";
			formStatus(githubPairMsg, `Paired ${repo} with ${secret}.`, "ok");
		})
		.catch((err) => formStatus(githubPairMsg, err instanceof Error ? err.message : "Could not pair the repo.", "warn"));
};
// GitHub repo test (PLAN GP4): asks the server to check one repo with a candidate
// token, saving nothing. The github-test reply has no HANDLERS arm (protocol F3c
// exception); it is rendered here from the request promise only, like MCP Test.
const githubTestBtnEl = githubTestBtn;
if (githubTestBtnEl) githubTestBtnEl.onclick = async () => {
	const repo = (githubTestRepo?.value || "").trim();
	const token = githubTestToken?.value || "";
	if (githubTestToken) githubTestToken.value = "";
	if (!repo || !token) { formStatus(githubPairMsg, "Enter a repo and a candidate token to test.", "warn"); return; }
	const label = githubTestBtnEl.textContent;
	githubTestBtnEl.disabled = true;
	githubTestBtnEl.textContent = "Testing\u2026";
	formStatus(githubPairMsg, "Testing connection\u2026", "info");
	try {
		const reply = /** @type {{ ok?: boolean; repo?: string; error?: string }} */ (await wsRequester.request({ type: "github.test", repo, token }));
		if (reply.ok) formStatus(githubPairMsg, `Connected \u2014 GitHub can access ${reply.repo || repo}.`, "ok");
		else formStatus(githubPairMsg, reply.error ? `Could not connect: ${reply.error}` : "Could not connect.", "warn");
	} catch (err) {
		formStatus(githubPairMsg, err instanceof Error ? err.message : "Could not connect.", "warn");
	} finally {
		githubTestBtnEl.disabled = false;
		githubTestBtnEl.textContent = label;
	}
};
