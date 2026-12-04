import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(__dirname, "..");

export function loadSpecs(rootDir = PLUGIN_ROOT) {
  const read = (file) => JSON.parse(fs.readFileSync(path.join(rootDir, "specs", file), "utf8"));
  const wirePath = path.join(rootDir, "specs", "wire-contract.json");
  return {
    catalog: read("desktop-pet-catalog.json"),
    fsm: read("desktop-pet-fsm.json"),
    physics: read("desktop-pet-physics.json"),
    kg: read("architecture-kg.json"),
    wireContract: fs.existsSync(wirePath) ? read("wire-contract.json") : null,
  };
}
