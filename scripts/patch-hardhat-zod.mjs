import { readFile, writeFile } from "node:fs/promises";

const entry = new URL("../node_modules/@nomicfoundation/hardhat-zod-utils/dist/src/index.js", import.meta.url);
const source = await readFile(entry, "utf8").catch((error) => {
  if (error.code !== "ENOENT") throw error;
});

if (source !== undefined) {
  // Hardhat's validator still uses the Zod 3 alias for validation issues.
  const updated = source.replace("result.error.errors.map(", "result.error.issues.map(");
  if (updated !== source) await writeFile(entry, updated);
}
