// App state (Arch F PR7-3): DOM refs and constants exported verbatim from app.js, plus the mutable
// appState container for what were top-level lets (importers cannot reassign imported bindings).
// Initializers run in original declaration order; app.js imports these at module eval (module
// scripts are deferred, so the DOM exists). Function-valued wiring consts stay in app.js.
import { createBlockCache } from "./block-cache.js";
import { createViewPatchStore } from "./view-patch.js";
import { LAST_CHAT_KEY, parseLastChatId } from "./last-chat.js";
import { parseStringSet, tryLocalGet } from "./storage-parse.js";

function readSavedLastChat() {
	return parseLastChatId(tryLocalGet(LAST_CHAT_KEY));
}

export const pageBuild = /** @type {HTMLMetaElement | null} */ (document.querySelector('meta[name="pdw-build"]'))?.content ?? ""; // PR7-6 checkJs cast
export const out = document.getElementById("transcript");
export const status = document.getElementById("status");
export const brandDot = document.getElementById("branddot");
export const pendingFormStatusEls = new Set();
export const titleEl = document.getElementById("title");
export const BASE_TITLE = document.title.trim() || "Pi Durable";
export const crumbEl = document.getElementById("crumb");
export const panelEl = document.getElementById("chatpanel");
export const panelBtn = document.getElementById("chatpanelbtn");
export const panelCloseBtn = document.getElementById("chatpanelclose");
export const phoneMq = window.matchMedia("(max-width: 760px)");
export const chatsBtn = document.getElementById("chatsbtn");
export const chatsClose = document.getElementById("chatsclose");
export const tabButtons = /** @type {HTMLButtonElement[]} */ ([...document.querySelectorAll("[data-chattab]")]);
export const tabSections = /** @type {HTMLElement[]} */ ([...document.querySelectorAll("[data-chatpanel]")]);
export const folderNoteEl = document.getElementById("foldernote");
export const openFolderBtn = document.getElementById("openfoldersettings");
export const schedCountEl = document.getElementById("schedcount");
export const modelChipEl = document.getElementById("modelchip");
export const ctxRingEl = document.getElementById("ctxring");
export const ringFillEl = document.getElementById("ringfill");
export const ctxPctEl = document.getElementById("ctxpcttext");
export const usageListEl = document.getElementById("usagelist");
export const workingElapsedEl = document.getElementById("workingelapsed");
export const branchBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("branchchat"));
export const deleteBtn = document.getElementById("deletechat");
export const chatList = document.getElementById("chatlist");
export const chatSearch = /** @type {HTMLInputElement | null} */ (document.getElementById("chatsearch"));
export const sideVersion = document.getElementById("sideversion");
export const railBtn = document.getElementById("railbtn");
export const railNew = document.getElementById("railnew");
export const wsFolderNav = document.getElementById("wsfoldernav");
export const wsFolderBody = document.getElementById("wsfolderbody");
export const wsFolderEmpty = document.getElementById("wsfolderempty");
export const dismissedNoticeKeys = new Set();
export const answered = new Set();
export const notifiedKeys = new Set();
export const questionsEl = document.getElementById("questions");
export const pushesEl = document.getElementById("pushes");
export const dockEl = document.getElementById("dock");
export const dockheadEl = document.getElementById("dockhead");
export const dockAnnounceEl = document.getElementById("dockannounce");
export const announcedDockKeys = new Set();
export const queuedEl = document.getElementById("queued");
export const subagentsEl = document.getElementById("subagents");
export const subagentBannerEl = document.getElementById("subagentbanner");
export const subagentBannerTextEl = document.getElementById("subagentbannertext");
export const decided = new Set();
export const openTools = new Set();
export const runOpen = new Set();
// EVERYTHING-OPEN (OPEN-1): manual collapses, recorded so a rebuilt run/tool row (its
// signature changes as a run grows) does not spring back open in Everything mode.
export const closedTools = new Set();
export const closedRuns = new Set();
export const blockCache = createBlockCache();
export const viewPatchStore = createViewPatchStore();
export const collapsedKey = "pdw-collapsed-folders";
export const expandedKey = "pdw-expanded-folders";
export const chatsEl = document.getElementById("chats");
export const splitEl = document.getElementById("chatsplit");
export const unreadKey = "pdw-unread-chats";
export const debugMetricsBox = /** @type {HTMLInputElement | null} */ (document.getElementById("debugmetrics"));
export const debugMetricsOut = document.getElementById("debugmetricsout");
export const renderMetrics = { count: 0, sum: 0, max: 0, lastEntries: 0 };
export const input = /** @type {HTMLTextAreaElement | null} */ (document.getElementById("msg"));
export const convoBtn = document.getElementById("convo");
export const voicedebugBtn = document.getElementById("voicedebug");
export const voicedebugdownloadBtn = document.getElementById("voicedebugdownload");
export const audioMsg = document.getElementById("audiomsg");
export const MIC_MAX_MS = 60000;
export const CONVO_ADVANCE_DELAY_MS = 400;
export const CONVO_THINKING_GRACE_MS = 3000;
export const SPEAK_TIMEOUT_MS = 390_000;
export const SPEECH_CHUNK_CHARS = 1000;
export const SPEECH_CACHE_MAX_CHUNKS = 20;
export const SPEECH_CACHE_MAX_BYTES = 10 * 1024 * 1024;
export const notifyBox = /** @type {HTMLInputElement | null} */ (document.getElementById("notify"));
export const notifyBar = document.getElementById("notifybar");
export const notifyAllow = document.getElementById("notifyallow");
export const notifyNotNow = document.getElementById("notifynotnow");
export const MAX_FOLDER_BYTES = 2 * 1024 * 1024 * 1024;
export const attachMenu = document.getElementById("attachmenu");
export const newFolder = /** @type {HTMLSelectElement | null} */ (document.getElementById("newfolder"));
export const newMsg = document.getElementById("newmsg");
export const reviewBox = /** @type {HTMLInputElement | null} */ (document.getElementById("review"));
export const reviewerSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById("reviewer"));
export const chatModelSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById("chatmodel"));
export const PROVIDER_LABELS = { anthropic: "Anthropic", openai: "OpenAI", meta: "Meta (Muse)" };
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export const keepBox = /** @type {HTMLInputElement | null} */ (document.getElementById("keepgoing"));
export const keepMax = /** @type {HTMLSelectElement | null} */ (document.getElementById("keepmax"));
export const bcBox = /** @type {HTMLInputElement | null} */ (document.getElementById("billioncontext"));
export const bcProtected = /** @type {HTMLInputElement | null} */ (document.getElementById("bcprotected"));
export const bcLatest = /** @type {HTMLInputElement | null} */ (document.getElementById("bclatest"));
export const bcKeepRecent = /** @type {HTMLInputElement | null} */ (document.getElementById("bckeeprecent"));
export const bcTurnAligned = /** @type {HTMLInputElement | null} */ (document.getElementById("bcturnaligned"));
export const delegatesBox = /** @type {HTMLInputElement | null} */ (document.getElementById("delegates"));
export const thinkingChat = /** @type {HTMLSelectElement | null} */ (document.getElementById("thinkingchat"));
export const modelSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById("model"));
export const limitInput = /** @type {HTMLInputElement | null} */ (document.getElementById("limit"));
export const maxTurnsInput = /** @type {HTMLInputElement | null} */ (document.getElementById("maxturns"));
export const maxSubagentsInput = /** @type {HTMLInputElement | null} */ (document.getElementById("maxsubagents"));
export const lanAllowInput = /** @type {HTMLInputElement | null} */ (document.getElementById("lanallow"));
export const settingsMsg = document.getElementById("settings-msg");
export const globalDlg = /** @type {HTMLDialogElement | null} */ (document.getElementById("globaldlg"));
export const unlockBar = document.getElementById("unlockbar");
export const unlockState = document.getElementById("unlockstate");
export const unlockForm = document.getElementById("unlockform");
export const unlockTokenInput = /** @type {HTMLInputElement | null} */ (document.getElementById("unlocktoken"));
export const unlockMsg = document.getElementById("unlockmsg");
export const unlockChip = document.getElementById("unlockchip");
export const settingsNav = /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll(".settings-nav button[data-section]"));
export const gatedSettingsSections = new Set(["voice", "ai", "git", "machines", "mcp", "secrets", "folders"]);
export const voiceKeys = document.getElementById("voicekeys");
export const voiceForm = document.getElementById("voicekeyform");
export const voiceLabel = /** @type {HTMLInputElement | null} */ (document.getElementById("voicelabel"));
export const voiceMsg = document.getElementById("voicemsg");
export const voiceNew = document.getElementById("voicenew");
export const voiceKey = /** @type {HTMLInputElement | null} */ (document.getElementById("voicekey"));
export const wsTitle = document.getElementById("wstitle");
export const wsModel = /** @type {HTMLSelectElement | null} */ (document.getElementById("wsmodel"));
export const wsThinking = /** @type {HTMLSelectElement | null} */ (document.getElementById("wsthinking"));
export const wsLimit = /** @type {HTMLInputElement | null} */ (document.getElementById("wslimit"));
export const wsMaxTurns = /** @type {HTMLInputElement | null} */ (document.getElementById("wsmaxturns"));
export const wsMcp = document.getElementById("wsmcp");
export const wsCfgMsg = document.getElementById("wscfgmsg");
export const wsVoice = /** @type {HTMLInputElement | null} */ (document.getElementById("wsvoice"));
export const wsScope = /** @type {HTMLSelectElement | null} */ (document.getElementById("wsscope"));
export const wsInternet = /** @type {HTMLInputElement | null} */ (document.getElementById("wsinternet"));
export const wsPushAllow = /** @type {HTMLInputElement | null} */ (document.getElementById("wspushallow"));
export const wsAgents = /** @type {HTMLTextAreaElement | null} */ (document.getElementById("wsagents"));
export const wsAgentsMsg = document.getElementById("wsagentsmsg");
export const wsAgentsCount = document.getElementById("wsagentscount");
export const wsDeleteMsg = document.getElementById("wsdeletemsg");
export const wsDeleteHint = document.getElementById("wsdeletehint");
export const wsRenameMsg = document.getElementById("wsrenamemsg");
export const wsRenameHint = document.getElementById("wsrenamehint");
export const wsNewName = /** @type {HTMLInputElement | null} */ (document.getElementById("wsnewname"));
export const wsFooter = document.getElementById("wsfooter");
export const wsDiscard = document.getElementById("wsdiscard");
export const thinkingSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById("thinking"));
export const instrText = /** @type {HTMLTextAreaElement | null} */ (document.getElementById("instrtext"));
export const instrMsg = document.getElementById("instrmsg");
export const schedText = /** @type {HTMLTextAreaElement | null} */ (document.getElementById("schedtext"));
export const schedKind = /** @type {HTMLSelectElement | null} */ (document.getElementById("schedkind"));
export const schedMsg = document.getElementById("schedmsg");
export const schedList = document.getElementById("schedlist");
export const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const gitRemoteForm = document.getElementById("gitremote");
export const gitRemoteInput = /** @type {HTMLInputElement | null} */ (document.getElementById("gitremoteurl"));
export const gitRemoteMsg = document.getElementById("gitremotemsg");
export const githubReposList = document.getElementById("githubreposlist");
export const githubPairForm = document.getElementById("githubpairform");
export const githubPairRepo = /** @type {HTMLInputElement | null} */ (document.getElementById("githubpairrepo"));
export const githubPairSecret = /** @type {HTMLInputElement | null} */ (document.getElementById("githubpairsecret"));
export const githubPairMsg = document.getElementById("githubpairmsg");
export const githubTestRepo = /** @type {HTMLInputElement | null} */ (document.getElementById("githubtestrepo"));
export const githubTestToken = /** @type {HTMLInputElement | null} */ (document.getElementById("githubtesttoken"));
export const githubTestBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("githubtestbtn"));
export const ttsUrlInput = /** @type {HTMLInputElement | null} */ (document.getElementById("ttsurl"));
export const sttUrlInput = /** @type {HTMLInputElement | null} */ (document.getElementById("stturl"));
export const ttsEmotionSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById("ttsEmotion"));
export const audioUrlMsg = document.getElementById("audiomsg2");
export const ttsModelInput = /** @type {HTMLInputElement | null} */ (document.getElementById("ttsmodel"));
export const ttsModelPick = /** @type {HTMLSelectElement | null} */ (document.getElementById("ttspick"));
export const ttsModelHint = document.getElementById("ttsmodelhint");
export const ttsSampleFile = /** @type {HTMLInputElement | null} */ (document.getElementById("ttssamplefile"));
export const ttsSampleUploadBtn = document.getElementById("ttssampleupload");
export const ttsSampleDeleteBtn = document.getElementById("ttssampledelete");
export const ttsSampleMsg = document.getElementById("ttssamplemsg");
export const ttsSampleStatus = document.getElementById("ttssamplestatus");
export const keySource = document.getElementById("keysource");
export const keyInput = /** @type {HTMLInputElement | null} */ (document.getElementById("keyinput"));
export const keyMsg = document.getElementById("keymsg");
export const keyClear = /** @type {HTMLButtonElement | null} */ (document.getElementById("keyclear"));
export const customProvId = /** @type {HTMLInputElement | null} */ (document.getElementById("customprov-id"));
export const customProvName = /** @type {HTMLInputElement | null} */ (document.getElementById("customprov-name"));
export const customProvBaseUrl = /** @type {HTMLInputElement | null} */ (document.getElementById("customprov-baseurl"));
export const customProvModels = /** @type {HTMLTextAreaElement | null} */ (document.getElementById("customprov-models"));
export const customProvContext = /** @type {HTMLInputElement | null} */ (document.getElementById("customprov-context"));
export const customProvMaxTokens = /** @type {HTMLInputElement | null} */ (document.getElementById("customprov-maxtokens"));
export const customProvKey = /** @type {HTMLInputElement | null} */ (document.getElementById("customprov-key"));
export const customProvMsg = document.getElementById("customprov-msg");
export const customProvList = document.getElementById("customprovider-list");
export const secretsList = document.getElementById("secretslist");
export const secretsForm = document.getElementById("secretsform");
export const portalMsg = document.getElementById("portalmsg");
export const portalStatusLine = document.getElementById("portalstatus");
export const portalHosts = document.getElementById("portalhosts");
export const portalAdd = document.getElementById("portaladd");
export const portalTestOut = document.getElementById("portaltestout");
export const secretsMsg = document.getElementById("secretsmsg");
export const secretsNote = document.getElementById("secretsnote");
export const grantList = document.getElementById("grantlist");
export const grantsBox = document.getElementById("grantsbox");
export const GRANT_SECRET = "github_repo_token";
export const mcpList = document.getElementById("mcplist");
export const mcpErrors = document.getElementById("mcperrors");
export const mcpMsg = document.getElementById("mcpmsg");

// PR7-6 fix: pre-PR7 these were sequential lets (let pendingRestoreId = readSavedLastChat(); let restorePending = pendingRestoreId !== null);
// inside the container literal the bare name no longer resolves, so the saved id is hoisted to one local read.
const savedLastChatId = readSavedLastChat();

export const appState = {
	ws: undefined,
	requestSeq: 0,
	retryMs: 1000,
	tabOpenWorking: undefined,
	tabOpenEntry: undefined,
	tabOpenConvId: null,
	lastBranchEntryId: null,
	viewConvId: null,
	openFolder: "",
	wsFolder: null,
	lastGroups: [],
	openId: null,
	mainChatId: null,
	pendingRestoreId: savedLastChatId,
	restorePending: savedLastChatId !== null,
	shownNoticeKey: null,
	shownNoticeKind: null,
	shownNoticeConversationId: null,
	noticeTimer: null,
	workingSince: null,
	workingTimer: null,
	lastWorkingDetail: null,
	lastWorkingBusy: false,
	// WORK-1 (EVERYTHING-OPEN): the working detail panel starts shown whenever detail text exists;
	// clicking the working label collapses it until the next run/chat reset sets this true again.
	workingDetailOpen: true,
	lastQuestions: [],
	liveQuestions: [],
	lastQueued: [],
	subagentParentId: null,
	lastPushes: [],
	viewSettings: {},
	// -10000 so a gap in the first second after load still resyncs immediately (performance.now origin).
	lastViewResyncAt: -10000,
	follow: true,
	lastTop: 0,
	// SCROLL-ON-SEND: anchored entry {entryId, conversationId} while its reply fills below it;
	// pendingAnchor {conversationId, baselineId} waits for the sent entry to render;
	// lastOwnEntryId is the newest own-turn entry id from the last render (send baseline).
	anchor: null,
	pendingAnchor: null,
	lastOwnEntryId: null,
	// Load-earlier paging (PLAN LE2): a page request is running, and the view
	// window does not start at the transcript beginning (earlier entries exist).
	earlierGeneration: undefined,
	earlierLoading: false,
	earlierRequestId: null,
	earlierGens: new Map(),
	hasEarlier: false,
	blockCacheConversationId: null,
	collapsed: parseStringSet(tryLocalGet(collapsedKey)),
	expanded: parseStringSet(tryLocalGet(expandedKey)),
	railOn: false,
	lastChats: [],
	lastGranted: [],
	lastPinned: [],
	lastChatOrder: {},
	workingById: {},
	attentionById: {},
	failedById: {},
	attentionOpenId: null,
	deniedNotifyStatusSig: "",
	unsupportedNotifyStatusSig: "",
	dedupeNotifyStatusSig: "",
	unreadById: {},
	tabIconEl: null,
	tabIconHref: "",
	debugMetricsOn: false,
	sttPending: false,
	ttsTimer: null,
	ttsGen: 0,
	ttsPending: false,
	pendingText: null,
	pendingSpeechTag: "",
	pendingSpeechVoiceKey: "",
	ttsLate: false,
	retiredTtsGen: null,
	deferredAutoText: null,
	speechSeqGen: 0,
	speechSeqState: null,
	deadSpeechChunks: null,
	pendingBlockedPlay: null,
	gestureResumeArmed: false,
	micStop: null,
	convoOn: false,
	convoPhase: "off",
	convoKeepGoingChatId: null,
	convoGen: 0,
	convoStarting: false,
	discardNextClip: false,
	convoAdvanceTimer: null,
	pendingAutoText: null,
	convoThinkingGraceTimer: null,
	convoSettledSeq: -1,
	autoRead: { baseline: undefined },
	audioEl: null,
	audioUrl: null,
	playSeq: 0,
	cachedSpeech: null,
	cachedSpeechKey: "",
	replyEl: null,
	silentUrl: null,
	notifyPromptDismissed: false,
	uploadCancelled: false,
	savedRail: false,
	lastChatModel: null,
	unlockUntil: 0,
	unlockWasOpen: false,
	wsMcpNames: [],
	wsFormSnapshot: null,
	current: null,
	audioSaving: false,
	keyProvider: "anthropic",
	keyProviders: {},
	portalScan: null,
	mcpConfigs: {},
	mcpEditing: null,
};
