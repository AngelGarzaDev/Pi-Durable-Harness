import { describe, expect, it } from "vitest";
import {
  diffManifests,
  parseManifest,
  serializeManifest,
  type ManifestEntry,
} from "../src/core/manifest.js";

const H = (c: string) => c.repeat(64);
const entry = (path: string, hash: string = H("a"), mode: ManifestEntry["mode"] = "644"): ManifestEntry => ({
  path,
  hash,
  mode,
});

describe("manifest serialize/parse (T1.4)", () => {
  it("round-trips and serializes identically for the same tree", () => {
    const entries = [entry("src/a.txt"), entry("README.md", H("b"), "755"), entry("link", H("c"), "link")];
    const text = serializeManifest(entries);
    expect(text.startsWith("avc-manifest 1\n")).toBe(true);
    expect(text.endsWith("\n")).toBe(true);
    expect(serializeManifest(entries)).toBe(text);
    expect(parseManifest(text)).toEqual([
      entry("README.md", H("b"), "755"),
      entry("link", H("c"), "link"),
      entry("src/a.txt"),
    ]);
  });

  it("sorts in byte order: B < _ < a", () => {
    const text = serializeManifest([entry("a"), entry("_"), entry("B")]);
    const paths = parseManifest(text).map((e) => e.path);
    expect(paths).toEqual(["B", "_", "a"]);
  });

  it("empty tree is just the header line", () => {
    expect(serializeManifest([])).toBe("avc-manifest 1\n");
    expect(parseManifest("avc-manifest 1\n")).toEqual([]);
  });

  it.each([
    ["wrong header", "avc-manifest 2\n"],
    ["missing trailing newline", `avc-manifest 1\n644 ${H("a")} a.txt`],
    ["bad mode", `avc-manifest 1\n777 ${H("a")} a.txt\n`],
    ["short hash", `avc-manifest 1\n644 abc a.txt\n`],
    ["absolute path", `avc-manifest 1\n644 ${H("a")} /etc/passwd\n`],
    ["dotdot path", `avc-manifest 1\n644 ${H("a")} ../escape\n`],
    ["empty segment", `avc-manifest 1\n644 ${H("a")} a//b\n`],
    ["blank line", `avc-manifest 1\n\n644 ${H("a")} a.txt\n`],
    ["unsorted", `avc-manifest 1\n644 ${H("a")} b.txt\n644 ${H("a")} a.txt\n`],
    ["duplicate", `avc-manifest 1\n644 ${H("a")} a.txt\n644 ${H("b")} a.txt\n`],
    ["crlf", `avc-manifest 1\r\n644 ${H("a")} a.txt\r\n`],
  ])("parse rejects: %s", (_name, text) => {
    expect(() => parseManifest(text)).toThrow(/invalid manifest/);
  });

  it("serialize rejects duplicates and invalid paths", () => {
    expect(() => serializeManifest([entry("a.txt"), entry("a.txt", H("b"))])).toThrow(/duplicate/);
    expect(() => serializeManifest([entry("/abs")])).toThrow(/invalid manifest path/);
    expect(() => serializeManifest([entry("../up")])).toThrow(/invalid manifest path/);
    expect(() => serializeManifest([entry("x", "not-a-hash")])).toThrow(/malformed blob hash/);
  });
});

describe("manifest diff (T1.4)", () => {
  const base = [entry("keep.txt"), entry("change.txt"), entry("mode.txt"), entry("gone.txt")];

  it("covers add, delete, content change and mode change", () => {
    const next = [
      entry("keep.txt"),
      entry("change.txt", H("b")),
      entry("mode.txt", H("a"), "755"),
      entry("new.txt", H("c")),
    ];
    const diff = diffManifests(base, next);
    expect(diff.added).toEqual([entry("new.txt", H("c"))]);
    expect(diff.deleted).toEqual([entry("gone.txt")]);
    expect(diff.modified).toEqual([entry("change.txt", H("b")), entry("mode.txt", H("a"), "755")]);
  });

  it("identical manifests diff empty", () => {
    expect(diffManifests(base, base)).toEqual({ added: [], modified: [], deleted: [] });
  });

  it("empty-to-tree and tree-to-empty", () => {
    expect(diffManifests([], base).added).toHaveLength(4);
    expect(diffManifests(base, []).deleted).toHaveLength(4);
  });
});
