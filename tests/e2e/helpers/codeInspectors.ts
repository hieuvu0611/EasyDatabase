/**
 * Codebase & Source Inspection Helpers
 * For structural, architectural, and design system verification
 */

import * as fs from "node:fs";
import * as path from "node:path";

export const ROOT_DIR = path.resolve(__dirname, "../../..");
export const SRC_DIR = path.join(ROOT_DIR, "src");

export function fileExists(relPath: string): boolean {
  return fs.existsSync(path.join(ROOT_DIR, relPath));
}

export function readFileContent(relPath: string): string {
  const fullPath = path.join(ROOT_DIR, relPath);
  if (!fs.existsSync(fullPath)) return "";
  return fs.readFileSync(fullPath, "utf-8");
}

export function countFileLines(relPath: string): number {
  const content = readFileContent(relPath);
  if (!content) return 0;
  return content.split("\n").length;
}

export function getAllTsFiles(dir: string, fileList: string[] = []): string[] {
  if (!fs.existsSync(dir)) return fileList;
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const filePath = path.join(dir, file);
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      if (file !== "node_modules" && file !== ".git" && file !== "dist") {
        getAllTsFiles(filePath, fileList);
      }
    } else if (file.endsWith(".ts") || file.endsWith(".tsx")) {
      fileList.push(filePath);
    }
  }
  return fileList;
}

/**
 * Searches for icon size usages like size={12} or size={10}
 */
export function findSmallIconUsages(content: string): number[] {
  const matches: number[] = [];
  const regex = /size=\{([0-9]+)\}/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    const sz = parseInt(match[1], 10);
    if (sz < 14) {
      matches.push(sz);
    }
  }
  return matches;
}

/**
 * Searches for hardcoded pixel font size classes: text-[10px], text-[11px], text-[12px], text-[9px]
 */
export function findArbitraryPxFontClasses(content: string): string[] {
  const matches: string[] = [];
  const regex = /text-\[(\d+)px\]/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    matches.push(match[0]);
  }
  return matches;
}
