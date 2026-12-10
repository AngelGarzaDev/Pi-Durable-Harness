#!/usr/bin/env node
/**
 * avcd entry point.
 *
 * `avcd setup` creates the dataset tree under AVC_ZFS_PARENT (T2.2).
 * The HTTP daemon itself is built in T2.3; until then the bare command
 * exits 5 like the scaffold did.
 */
import { readConfig, requireStore, requireZfsParent } from "../core/config.js";
import { AvcError, formatAvcError } from "../core/errors.js";
import { setupDatasets, type AvcdDeps } from "./ops.js";
import { Zfs } from "./zfs.js";

async function main(): Promise<number> {
  const command = process.argv[2];
  if (command === "setup") {
    const cfg = readConfig();
    const storeDir = requireStore(cfg);
    const parent = requireZfsParent(cfg);
    const deps: AvcdDeps = {
      storeDir,
      zfs: new Zfs(parent),
      parent,
      wsMountRoot: cfg.wsMountRoot ?? "",
    };
    const result = await setupDatasets(deps);
    console.log(
      `avcd setup: parent=${result.parent} store=${result.storeDataset} ` +
        `main=${result.mainDataset} ws=${result.wsDataset} test=${result.testDataset}`,
    );
    return 0;
  }
  console.error("avcd: internal: not implemented yet (Phase 2, T2.3; see docs/AGENT-VCS.md)");
  return 5;
}

main().then(
  (code) => {
    process.exit(code);
  },
  (err: unknown) => {
    if (err instanceof AvcError) {
      console.error(formatAvcError(err));
      process.exit(err.exitCode);
    }
    console.error(`avcd: internal: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(5);
  },
);
