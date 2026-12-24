// Planning a folder deletion: which chats it hides and which saved state it drops. Pure, so it can be tested
// without a server. The server deletes the files on the runner first; only a success reaches this cleanup, so a
// runner failure changes nothing. Chats are hidden (like chat delete: history stays in storage), never hard-deleted.
import type { ChatFolders } from "./chat-folder.js";
import type { ChatOrder } from "./chat-order.js";
import type { WorkspaceConfigs } from "./workspace-config.js";
import type { SecretGrants } from "../secrets/secret-grants.js";

export function chatsInFolder(chatFolders: ChatFolders, folder: string): string[] {
	return Object.entries(chatFolders).filter(([, f]) => f === folder).map(([id]) => id);
}

export type FolderDeletePlan = {
	folder: string;
	chatIds: string[];
	chatFolders: ChatFolders;
	workspaceConfigs: WorkspaceConfigs;
	folderPins: string[];
	grants: SecretGrants;
	voiceChats: Record<string, string>;
	chatOrder: ChatOrder;
};

export function planFolderDelete(args: {
	folder: string;
	chatFolders: ChatFolders;
	workspaceConfigs: WorkspaceConfigs;
	folderPins: string[];
	grants: SecretGrants;
	voiceChats: Record<string, string>;
	chatOrder: ChatOrder;
}): FolderDeletePlan {
	const { folder } = args;
	const chatIds = chatsInFolder(args.chatFolders, folder);
	const chatFolders: ChatFolders = {};
	for (const [id, f] of Object.entries(args.chatFolders)) if (f !== folder) chatFolders[id] = f;
	const workspaceConfigs: WorkspaceConfigs = { ...args.workspaceConfigs };
	delete workspaceConfigs[folder];
	const grants: SecretGrants = { ...args.grants };
	delete grants[folder];
	const voiceChats: Record<string, string> = { ...args.voiceChats };
	delete voiceChats[folder];
	const chatOrder: ChatOrder = { ...args.chatOrder };
	delete chatOrder[folder];
	return {
		folder,
		chatIds,
		chatFolders,
		workspaceConfigs,
		folderPins: args.folderPins.filter((f) => f !== folder),
		grants,
		voiceChats,
		chatOrder,
	};
}
