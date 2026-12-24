// Planning a folder rename: which saved state moves to the new name. Pure, so it can be tested without a
// server. The server moves the files on the runner first; only a success reaches this rewrite, so a runner
// refusal changes nothing. Chats keep their ids, history and grants — only the folder key they point at changes.
import type { ChatFolders } from "./chat-folder.js";
import type { ChatOrder } from "./chat-order.js";
import type { WorkspaceConfigs } from "./workspace-config.js";
import type { SecretGrants } from "../secrets/secret-grants.js";

export type FolderRenamePlan = {
	folder: string;
	newFolder: string;
	chatIds: string[];
	chatFolders: ChatFolders;
	workspaceConfigs: WorkspaceConfigs;
	folderPins: string[];
	grants: SecretGrants;
	voiceChats: Record<string, string>;
	chatOrder: ChatOrder;
};

export function planFolderRename(args: {
	folder: string;
	newFolder: string;
	chatFolders: ChatFolders;
	workspaceConfigs: WorkspaceConfigs;
	folderPins: string[];
	grants: SecretGrants;
	voiceChats: Record<string, string>;
	chatOrder: ChatOrder;
}): FolderRenamePlan {
	const { folder, newFolder } = args;
	const chatFolders: ChatFolders = {};
	const chatIds: string[] = [];
	for (const [id, f] of Object.entries(args.chatFolders)) {
		if (f === folder) {
			chatFolders[id] = newFolder;
			chatIds.push(id);
		} else {
			chatFolders[id] = f;
		}
	}
	const workspaceConfigs: WorkspaceConfigs = { ...args.workspaceConfigs };
	if (Object.hasOwn(workspaceConfigs, folder)) {
		workspaceConfigs[newFolder] = workspaceConfigs[folder]!;
		delete workspaceConfigs[folder];
	}
	const grants: SecretGrants = { ...args.grants };
	if (Object.hasOwn(grants, folder)) {
		grants[newFolder] = grants[folder]!;
		delete grants[folder];
	}
	const voiceChats: Record<string, string> = { ...args.voiceChats };
	if (Object.hasOwn(voiceChats, folder)) {
		voiceChats[newFolder] = voiceChats[folder]!;
		delete voiceChats[folder];
	}
	const chatOrder: ChatOrder = { ...args.chatOrder };
	if (Object.hasOwn(chatOrder, folder)) {
		chatOrder[newFolder] = chatOrder[folder]!;
		delete chatOrder[folder];
	}
	return {
		folder,
		newFolder,
		chatIds,
		chatFolders,
		workspaceConfigs,
		// The pin keeps its place in the order, under the new name.
		folderPins: args.folderPins.map((f) => (f === folder ? newFolder : f)),
		grants,
		voiceChats,
		chatOrder,
	};
}
