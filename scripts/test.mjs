// Runs Vitest with a normalised working directory. On Windows, a lowercase drive letter in the
// working directory (e.g. "d:\" as opened by some editors) makes Vitest 5 load its runner twice
// and every suite fails with "Cannot read properties of undefined (reading 'config')".
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = process.cwd().replace(/^[a-z]:/, (drive) => drive.toUpperCase());
const bin = fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url)).replace(/^[a-z]:/, (d) => d.toUpperCase());
const result = spawnSync(process.execPath, [bin, "run", ...process.argv.slice(2)], { cwd, stdio: "inherit" });
process.exit(result.status ?? 1);
