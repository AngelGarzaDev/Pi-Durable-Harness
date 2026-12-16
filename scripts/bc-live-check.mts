// Live check for billion-context (BC9). Uses the real Anthropic API with claude-haiku-5-5 and a 100000-token context limit.
// Run: ANTHROPIC_API_KEY="$(cat secrets/anthropic_api_key)" node --import tsx scripts/bc-live-check.mts
// Costs a few cents at most (four short turns). Not part of npm test.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { billionContextExtension } from "../src/extensions/billion-context/extension.ts";
import { COMPRESS_TOOL_NAME } from "../src/extensions/billion-context/tools.ts";

const MODEL = "claude-haiku-5-5";
if (!process.env.ANTHROPIC_API_KEY) throw new Error("set ANTHROPIC_API_KEY (see the comment at the top)");
const dir = mkdtempSync(join(tmpdir(), "bc-live-"));
const models = createModels();
models.setProvider(anthropicProvider());
const registry = createRegistry();
registry.install(billionContextExtension({ contextLimit: () => 100000 }));
const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
harness.resume();
const conv = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "anthropic", modelId: MODEL } } });

async function send(content: string) {
	const s = await conv.submit({ type: "input", content }, BACKGROUND_CONTEXT);
	await s.wait(BACKGROUND_CONTEXT);
}
async function entries(): Promise<any[]> {
	const watch = await conv.watch(BACKGROUND_CONTEXT);
	watch.start(() => {});
	await new Promise((r) => setTimeout(r, 300));
	const out = watch.value.entries as any[];
	watch.stop?.();
	return out;
}

await send("Reply with exactly the word ALPHA and nothing else.");
await send("Reply with exactly the word BRAVO and nothing else.");
await send(
	`Call the ${COMPRESS_TOOL_NAME} tool now, once. Its content must be exactly this text:\nm00001–m00004 first two exchanges\nSUMMARY: the user asked for the words ALPHA and BRAVO; both were given.\nAfter the tool result, reply with the word DONE.`,
);
await send("Which two words did you reply with earlier? Answer in one short line.");

const es = await entries();
const kinds = es.map((e) => e.kind);
const fold = es.find((e) => e.kind === "bc.fold");
const answers = es.filter((e) => e.kind === "pi.assistant").map((e) => (e.model?.[0]?.content ?? []).map((b: any) => b.text ?? "").join(""));
const usage = es.reduce(
	(acc, e) => {
		const u = e.model?.[0]?.usage;
		if (e.model?.[0]?.role === "assistant" && u) {
			acc.input += u.input ?? 0;
			acc.output += u.output ?? 0;
		}
		return acc;
	},
	{ input: 0, output: 0 },
);
console.log(JSON.stringify({ kinds, foldFound: fold !== undefined, foldRange: fold ? `${fold.data.startRef}-${fold.data.endRef}` : null, lastAnswer: answers.at(-1), usage }, null, 2));
process.exit(0);
