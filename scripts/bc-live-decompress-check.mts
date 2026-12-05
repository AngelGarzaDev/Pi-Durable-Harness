// Live check for the decompress bug (docs/bugs/decompress-not-used.md). Same setup as bc-live-check.mts.
// Only the fold step gives refs (so the fold exists). The recall prompt gives no refs and does not name decompress. Uses the real Anthropic API with claude-haiku-5-5 and a 100000-token context limit.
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
import { billionContextExtension } from "../src/billion-context/extension.ts";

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
await send(`Call the compress tool now, once. Its content must be exactly this text:\nm00001–m00004 first two exchanges\nSUMMARY: the user asked for two single words; ALPHA and BRAVO were given.\nAfter the tool, reply with just: FOLDED`);
await send("What exact sentence did I send you first, word for word? Quote it exactly.");

const es = await entries();
const kinds = es.map((e) => e.kind);
const fold = es.find((e) => e.kind === "bc.fold");
const toolCalls = es.filter((e) => e.kind === "pi.assistant").flatMap((e) => (e.model?.[0]?.content ?? []).filter((b: any) => b.type === "toolCall").map((b: any) => b.name));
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
console.log(JSON.stringify({ foldEditText: JSON.stringify(fold?.edits?.[0]?.messages ?? null).slice(0, 500), results: es.filter((e) => e.kind === "pi.tool-result").map((e) => JSON.stringify(e.model?.[0]?.content).slice(0, 300)), kinds, foldFound: fold !== undefined, toolCalls, decompressCalled: toolCalls.includes("decompress"), lastAnswer: answers.at(-1), usage }, null, 2));
process.exit(0);
