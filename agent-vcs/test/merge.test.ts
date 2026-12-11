import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getBlob, putBlob } from "../src/core/blobs.js";
import { initStore } from "../src/core/db.js";
import { mergeIntoWorkspace, mergeTrees } from "../src/core/merge.js";
import {
  parseManifest,
  serializeManifest,
  type ManifestEntry,
  type ManifestMode,
} from "../src/core/manifest.js";

let base: string;
let store: string;

function entry(path: string, content: string | Buffer, mode: ManifestMode = "644"): ManifestEntry {
  const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  return { mode, hash: putBlob(store, bytes), path };
}

function contentOf(e: ManifestEntry): string {
  return getBlob(store, e.hash).toString("utf8");
}

function byPath(entries: readonly ManifestEntry[]): Map<string, ManifestEntry> {
  return new Map(entries.map((e) => [e.path, e]));
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "avc-t31-"));
  store = join(base, "store");
  initStore(store);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("three-way merge rows (T3.1)", () => {
  it("ours equals base: take theirs, including deletion and addition", () => {
    const b = [entry("a.txt", "base-a\n"), entry("gone.txt", "gone\n")];
    const o = [...b];
    const t = [entry("a.txt", "theirs-a\n"), entry("new.txt", "new\n")];
    const r = mergeTrees(b, o, t, store);
    expect(r.conflicts).toEqual([]);
    const m = byPath(r.manifest);
    expect(contentOf(m.get("a.txt")!)).toBe("theirs-a\n");
    expect(m.has("gone.txt")).toBe(false);
    expect(contentOf(m.get("new.txt")!)).toBe("new\n");
  });

  it("theirs equals base: take ours, including deletion", () => {
    const b = [entry("a.txt", "base\n"), entry("gone.txt", "gone\n")];
    const t = [...b];
    const o = [entry("a.txt", "ours\n")];
    const r = mergeTrees(b, o, t, store);
    expect(r.conflicts).toEqual([]);
    const m = byPath(r.manifest);
    expect(contentOf(m.get("a.txt")!)).toBe("ours\n");
    expect(m.has("gone.txt")).toBe(false);
  });

  it("ours equals theirs: take ours even when both changed base", () => {
    const b = [entry("a.txt", "base\n")];
    const o = [entry("a.txt", "same change\n")];
    const t = [entry("a.txt", "same change\n")];
    const r = mergeTrees(b, o, t, store);
    expect(r.conflicts).toEqual([]);
    expect(contentOf(r.manifest[0]!)).toBe("same change\n");
  });

  it("both changed different lines: clean text merge via git merge-file", () => {
    const b = [entry("a.txt", "one\ntwo\nthree\n")];
    const o = [entry("a.txt", "ONE\ntwo\nthree\n")];
    const t = [entry("a.txt", "one\ntwo\nTHREE\n")];
    const r = mergeTrees(b, o, t, store);
    expect(r.conflicts).toEqual([]);
    expect(contentOf(r.manifest[0]!)).toBe("ONE\ntwo\nTHREE\n");
  });

  it("both changed same line: text conflict, pure merge keeps ours", () => {
    const b = [entry("a.txt", "base\n")];
    const o = [entry("a.txt", "ours\n")];
    const t = [entry("a.txt", "theirs\n")];
    const r = mergeTrees(b, o, t, store);
    expect(r.conflicts).toEqual([{ path: "a.txt", reason: "text" }]);
    expect(contentOf(r.manifest[0]!)).toBe("ours\n");
  });

  it("both added: clean merge against empty base, and conflicting add", () => {
    const o = [entry("a.txt", "")];
    const t = [entry("a.txt", "one\ntwo\n")];
    const clean = mergeTrees([], o, t, store);
    expect(clean.conflicts).toEqual([]);
    expect(contentOf(clean.manifest[0]!)).toBe("one\ntwo\n");

    const conflict = mergeTrees(
      [],
      [entry("b.txt", "ours-only-line\n")],
      [entry("b.txt", "theirs-only-line\n")],
      store,
    );
    expect(conflict.conflicts).toEqual([{ path: "b.txt", reason: "text" }]);
  });

  it("binary on either side: binary conflict, keep ours", () => {
    const b = [entry("bin.dat", Buffer.from([0x62, 0x00, 0x62, 0x0a]))];
    const o = [entry("bin.dat", Buffer.from([0x6f, 0x00, 0x6f, 0x0a]))];
    const t = [entry("bin.dat", Buffer.from([0x74, 0x00, 0x74, 0x0a]))];
    const r = mergeTrees(b, o, t, store);
    expect(r.conflicts).toEqual([{ path: "bin.dat", reason: "binary" }]);
    expect(r.manifest[0]!.hash).toBe(o[0]!.hash);
  });

  it("symlink changed on both sides: binary conflict, keep ours", () => {
    const b = [entry("link", "base-target", "link")];
    const o = [entry("link", "ours-target", "link")];
    const t = [entry("link", "theirs-target", "link")];
    const r = mergeTrees(b, o, t, store);
    expect(r.conflicts).toEqual([{ path: "link", reason: "binary" }]);
    expect(r.manifest[0]).toEqual(o[0]);

    // One side turned a regular file into a symlink, other edited it.
    const b2 = [entry("f", "base\n")];
    const o2 = [entry("f", "target-of-link", "link")];
    const t2 = [entry("f", "theirs edit\n")];
    const r2 = mergeTrees(b2, o2, t2, store);
    expect(r2.conflicts).toEqual([{ path: "f", reason: "binary" }]);
  });

  it("delete vs modify: delete-modify conflict, keep the changed file", () => {
    const b = [entry("a.txt", "base\n")];
    const modified = [entry("a.txt", "modified\n")];
    const r1 = mergeTrees(b, [], modified, store);
    expect(r1.conflicts).toEqual([{ path: "a.txt", reason: "delete-modify" }]);
    expect(contentOf(r1.manifest[0]!)).toBe("modified\n");

    const r2 = mergeTrees(b, modified, [], store);
    expect(r2.conflicts).toEqual([{ path: "a.txt", reason: "delete-modify" }]);
    expect(contentOf(r2.manifest[0]!)).toBe("modified\n");
  });

  it("mode merges separately from content", () => {
    const b = [entry("run.sh", "echo base\n")];
    const o = [entry("run.sh", "echo base\n", "755")];
    const t = [entry("run.sh", "echo theirs\n")];
    const r = mergeTrees(b, o, t, store);
    expect(r.conflicts).toEqual([]);
    expect(r.manifest[0]!.mode).toBe("755");
    expect(contentOf(r.manifest[0]!)).toBe("echo theirs\n");
  });

  it("both changed mode to different values: mode conflict, keep ours", () => {
    const b = [entry("f", "same\n")];
    const o = [entry("f", "same\n", "755")];
    const t = [entry("f", "same\n", "link")];
    const r = mergeTrees(b, o, t, store);
    expect(r.conflicts).toEqual([{ path: "f", reason: "mode" }]);
    expect(r.manifest[0]!.mode).toBe("755");
    expect(r.manifest[0]!.hash).toBe(b[0]!.hash);
  });

  it("result manifest is valid: sorted, no duplicates, round-trips", () => {
    const b = [entry("z.txt", "z\n"), entry("a.txt", "a\n")];
    const o = [entry("z.txt", "z ours\n"), entry("a.txt", "a\n")];
    const t = [entry("z.txt", "z\n"), entry("a.txt", "a theirs\n"), entry("m.txt", "m\n")];
    const r = mergeTrees(b, o, t, store);
    expect(r.conflicts).toEqual([]);
    expect(r.manifest.map((e) => e.path)).toEqual(["a.txt", "m.txt", "z.txt"]);
    expect(parseManifest(serializeManifest(r.manifest))).toEqual(r.manifest);
  });
});

describe("mergeIntoWorkspace (T3.1)", () => {
  it("text conflict writes diff3 markers labelled workspace/base/main and still reports", () => {
    const wsDir = join(base, "ws");
    mkdirSync(wsDir, { recursive: true });
    const b = [entry("a.txt", "base line\n")];
    const o = [entry("a.txt", "workspace line\n")];
    const t = [entry("a.txt", "main line\n")];
    writeFileSync(join(wsDir, "a.txt"), "workspace line\n");

    const r = mergeIntoWorkspace(b, o, t, store, wsDir);
    expect(r.conflicts).toEqual([{ path: "a.txt", reason: "text" }]);
    const written = readFileSync(join(wsDir, "a.txt"), "utf8");
    expect(written).toContain("<<<<<<< workspace");
    expect(written).toContain("||||||| base");
    expect(written).toContain(">>>>>>> main");
    expect(written).toContain("workspace line");
    expect(written).toContain("base line");
    expect(written).toContain("main line");
  });

  it("clean result is materialized, deleted paths removed, untracked left alone", () => {
    const wsDir = join(base, "ws");
    mkdirSync(wsDir, { recursive: true });
    const b = [entry("keep.txt", "base\n"), entry("drop.txt", "drop\n")];
    const o = [...b];
    const t = [entry("keep.txt", "from main\n")];
    writeFileSync(join(wsDir, "keep.txt"), "base\n");
    writeFileSync(join(wsDir, "drop.txt"), "drop\n");
    writeFileSync(join(wsDir, "untracked.txt"), "mine\n");

    const r = mergeIntoWorkspace(b, o, t, store, wsDir);
    expect(r.conflicts).toEqual([]);
    expect(readFileSync(join(wsDir, "keep.txt"), "utf8")).toBe("from main\n");
    expect(existsSync(join(wsDir, "drop.txt"))).toBe(false);
    expect(readFileSync(join(wsDir, "untracked.txt"), "utf8")).toBe("mine\n");
  });

  it("binary conflict keeps workspace version on disk", () => {
    const wsDir = join(base, "ws");
    mkdirSync(wsDir, { recursive: true });
    const b = [entry("bin.dat", Buffer.from([0x62, 0x00, 0x0a]))];
    const o = [entry("bin.dat", Buffer.from([0x6f, 0x00, 0x0a]))];
    const t = [entry("bin.dat", Buffer.from([0x74, 0x00, 0x0a]))];
    writeFileSync(join(wsDir, "bin.dat"), Buffer.from([0x6f, 0x00, 0x0a]));

    const r = mergeIntoWorkspace(b, o, t, store, wsDir);
    expect(r.conflicts).toEqual([{ path: "bin.dat", reason: "binary" }]);
    expect(readFileSync(join(wsDir, "bin.dat"))).toEqual(Buffer.from([0x6f, 0x00, 0x0a]));
  });

  it("symlink result is recreated as a symlink", () => {
    const wsDir = join(base, "ws");
    mkdirSync(wsDir, { recursive: true });
    writeFileSync(join(wsDir, "target.txt"), "hi\n");
    const b = [entry("link", "old-target", "link")];
    const o = [...b];
    const t = [entry("link", "target.txt", "link")];
    symlinkSync("old-target", join(wsDir, "link"));

    const r = mergeIntoWorkspace(b, o, t, store, wsDir);
    expect(r.conflicts).toEqual([]);
    expect(readFileSync(join(wsDir, "link"), "utf8")).toBe("hi\n");
  });
});
