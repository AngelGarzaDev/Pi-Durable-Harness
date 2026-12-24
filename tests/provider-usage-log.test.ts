import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeUsageLogHandler } from '../src/extensions/provider-request-log/usage.ts';
import { PROVIDER_REQUEST_LOG_EXTENSION, providerRequestLogExtension } from '../src/extensions/provider-request-log/extension.ts';

// CACHE-LOG (docs/agents/cards/CACHE.md): one provider-usage line per model answer, with
// cache-drop detection against the same chat's previous answer. Fakes only; no pi packages.

type Rec = Record<string, unknown>;

function msg(over: Rec = {}): Rec {
	const base: Rec = {
		provider: 'meta',
		model: 'llama-x',
		usage: { input: 100, output: 10, cacheRead: 40000, cacheWrite: 900, cost: { total: 0.00012 } },
	};
	return { ...base, ...over };
}

function use(input: number, cacheRead: number, cacheWrite = 0, output = 10, cost: unknown = { total: 0.001 }): Rec {
	return { input, output, cacheRead, cacheWrite, cost };
}

const api = (chat: unknown, t: number): Rec => ({ conversationId: chat, now: () => t });

function collect() {
	const lines: string[] = [];
	const handler = makeUsageLogHandler((l) => lines.push(l));
	return { lines, handler };
}

test('first answer logs the exact line with gap=first and no drop flag', () => {
	const { lines, handler } = collect();
	handler(msg(), api(5, 100000) as never, undefined as never);
	assert.deepEqual(lines, [
		'provider-usage chat=5 model=meta/llama-x input=100 cacheRead=40000 cacheWrite=900 output=10 hit=98% cost=0.00012 gap=first',
	]);
});

test('normal growth logs the right gap and no drop', () => {
	const { lines, handler } = collect();
	handler(msg(), api(5, 100000) as never, undefined as never);
	handler(msg({ usage: use(120, 40900, 200) }), api(5, 130000) as never, undefined as never);
	assert.equal(lines.length, 2);
	assert.match(lines[1], /gap=30s$/);
	assert.ok(!lines[1].includes('cache-drop'), lines[1]);
	assert.match(lines[1], /cacheRead=40900/);
});

test('a sudden full miss after a prompt of at least 4096 logs cache-drop=yes with the right gap', () => {
	const { lines, handler } = collect();
	handler(msg(), api(5, 100000) as never, undefined as never);
	handler(msg({ usage: use(41000, 0, 0) }), api(5, 145000) as never, undefined as never);
	assert.equal(lines.length, 2);
	assert.ok(lines[1].includes('cache-drop=yes'), lines[1]);
	assert.ok(lines[1].includes('gap=45s'), lines[1]);
	assert.ok(lines[1].includes('hit=0%'), lines[1]);
});

test('drop boundary: previous prompt 4096, cacheRead at half is not a drop, one under half is', () => {
	const { lines, handler } = collect();
	handler(msg({ usage: use(4096, 0) }), api(1, 0) as never, undefined as never);
	handler(msg({ usage: use(2000, 2048) }), api(1, 10000) as never, undefined as never);
	assert.ok(!lines[1].includes('cache-drop'), lines[1]);
	handler(msg({ usage: use(4096, 0) }), api(2, 0) as never, undefined as never);
	handler(msg({ usage: use(2000, 2047) }), api(2, 10000) as never, undefined as never);
	assert.ok(lines[3].includes('cache-drop=yes'), lines[3]);
});

test('a full miss after a small previous prompt logs no drop', () => {
	const { lines, handler } = collect();
	handler(msg({ usage: use(900, 100) }), api(7, 0) as never, undefined as never);
	handler(msg({ usage: use(1000, 0) }), api(7, 5000) as never, undefined as never);
	assert.equal(lines.length, 2);
	assert.ok(!lines[1].includes('cache-drop'), lines[1]);
});

test('a model switch logs cache-drop=model-changed, not cache-drop=yes', () => {
	const { lines, handler } = collect();
	handler(msg(), api(5, 100000) as never, undefined as never);
	handler(msg({ provider: 'openai', model: 'gpt-y', usage: use(41000, 0) }), api(5, 110000) as never, undefined as never);
	assert.ok(lines[1].includes('cache-drop=model-changed'), lines[1]);
	assert.ok(!lines[1].includes('cache-drop=yes'), lines[1]);
	assert.ok(lines[1].includes('model=openai/gpt-y'), lines[1]);
});

test('two chats keep independent last-answer state', () => {
	const { lines, handler } = collect();
	handler(msg(), api('a', 100000) as never, undefined as never);
	handler(msg({ usage: use(41000, 0) }), api('b', 101000) as never, undefined as never);
	assert.ok(lines[1].includes('gap=first'), lines[1]);
	assert.ok(!lines[1].includes('cache-drop'), lines[1]);
	handler(msg({ usage: use(41000, 0) }), api('a', 160000) as never, undefined as never);
	assert.ok(lines[2].includes('cache-drop=yes'), lines[2]);
	assert.ok(lines[2].includes('gap=60s'), lines[2]);
});

test('a zero-size prompt logs nothing, and state is not updated by it', () => {
	const { lines, handler } = collect();
	handler(msg(), api(5, 100000) as never, undefined as never);
	handler(msg({ usage: use(0, 0, 0, 3) }), api(5, 110000) as never, undefined as never);
	assert.equal(lines.length, 1);
	handler(msg({ usage: use(41000, 0) }), api(5, 130000) as never, undefined as never);
	assert.ok(lines[1].includes('gap=30s'), lines[1]);
});

test('missing usage, missing cost and odd shapes never throw', () => {
	const { lines, handler } = collect();
	for (const bad of [null, undefined, 'text', 42, {}, { usage: null }, { usage: 'x' }]) {
		handler(bad as never, api(3, 1000) as never, undefined as never);
	}
	assert.deepEqual(lines, []);
	handler(msg({ usage: { input: 10, output: 1, cacheRead: 20, cacheWrite: 5 } }), api(3, 2000) as never, undefined as never);
	assert.ok(lines[0].includes('cost=0'), lines[0]);
	handler(msg({ usage: use(10, 20, 5, 1, { total: 'free' }) }), api(3, 3000) as never, undefined as never);
	assert.ok(lines[1].includes('cost=0'), lines[1]);
	handler(msg({ usage: use(10, 20, 5, 1, null) }), api(3, 4000) as never, undefined as never);
	assert.ok(lines[2].includes('cost=0'), lines[2]);
});

test('missing provider and model log model=unknown; missing api.now falls back without throwing', () => {
	const { lines, handler } = collect();
	handler({ usage: use(10, 20) }, { conversationId: 9 } as never, undefined as never);
	assert.ok(lines[0].includes('model=unknown'), lines[0]);
	assert.ok(lines[0].includes('chat=9'), lines[0]);
});

test('wiring: the extension registers afterResponse beside beforeProviderRequest', () => {
	const ext = readFileSync(new URL('../src/extensions/provider-request-log/extension.ts', import.meta.url), 'utf8');
	assert.ok(ext.includes('afterResponse: makeUsageLogHandler()'), 'afterResponse hook wired');
	assert.ok(ext.includes('beforeProviderRequest: makeProviderRequestLogHandler()'), 'existing request hook unchanged');
});

test('a throwing log sink never throws and does not lose the state update', () => {
	const lines: string[] = [];
	let calls = 0;
	const handler = makeUsageLogHandler((l) => {
		calls++;
		if (calls === 1) throw new Error('sink fail');
		lines.push(l);
	});
	handler(msg({ usage: use(100, 5000) }), api(5, 100000) as never, undefined as never);
	handler(msg({ usage: use(5100, 0) }), api(5, 110000) as never, undefined as never);
	assert.equal(lines.length, 1);
	assert.ok(lines[0].includes('cache-drop=yes'), lines[0]);
});

test('an empty conversation id logs chat=unknown', () => {
	const { lines, handler } = collect();
	handler(msg(), api('', 1000) as never, undefined as never);
	assert.ok(lines[0].startsWith('provider-usage chat=unknown '), lines[0]);
});

test('a throwing or non-finite api.now falls back to the wall clock', () => {
	const { lines, handler } = collect();
	const throwingApi = { conversationId: 7, now: () => { throw new Error('no clock'); } };
	handler(msg(), throwingApi as never, undefined as never);
	handler(msg(), { conversationId: 7, now: () => Number.NaN } as never, undefined as never);
	assert.equal(lines.length, 2);
	assert.ok(lines[0].includes('gap=first'), lines[0]);
	assert.match(lines[1], /gap=\d+s$/);
});

test('cost edges: present zero formats as 0.00000 and a huge total uses String form', () => {
	const { lines, handler } = collect();
	handler(msg({ usage: use(10, 20, 0, 10, { total: 0 }) }), api(1, 1000) as never, undefined as never);
	handler(msg({ usage: use(10, 20, 0, 10, { total: 1e21 }) }), api(1, 2000) as never, undefined as never);
	assert.ok(lines[0].includes('cost=0.00000'), lines[0]);
	assert.ok(lines[1].includes('cost=1e+21'), lines[1]);
});

test('provider-only and model-only messages log the single present value', () => {
	const { lines, handler } = collect();
	handler({ provider: 'meta', usage: use(10, 20) }, api(2, 1000) as never, undefined as never);
	handler({ model: 'llama', usage: use(10, 20) }, api(2, 2000) as never, undefined as never);
	assert.ok(lines[0].includes('model=meta '), lines[0]);
	assert.ok(lines[1].includes('model=llama '), lines[1]);
});

test('wiring: the extension object exposes afterResponse as a function', () => {
	const ext = providerRequestLogExtension();
	assert.equal(ext.name, PROVIDER_REQUEST_LOG_EXTENSION);
	const handlers = (ext.hooks?.[0]?.handlers ?? {}) as Record<string, unknown>;
	assert.equal(typeof handlers.afterResponse, 'function');
	assert.equal(typeof handlers.beforeProviderRequest, 'function');
});
