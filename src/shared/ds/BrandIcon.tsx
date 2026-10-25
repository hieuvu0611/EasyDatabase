import postgres from "./assets/icons/engine-postgres.svg";
import mysql from "./assets/icons/engine-mysql.svg";
import mongo from "./assets/icons/engine-mongo.svg";
import redis from "./assets/icons/engine-redis.svg";
import s3 from "./assets/icons/storage-s3.svg";
import sql from "./assets/icons/format-sql.svg";
import json from "./assets/icons/format-json.svg";
import csv from "./assets/icons/format-csv.svg";
import prisma from "./assets/icons/format-prisma.svg";
import text from "./assets/icons/format-text.svg";
import folder from "./assets/icons/folder.svg";
import folderOpen from "./assets/icons/folder-open.svg";
import folderDb from "./assets/icons/folder-db.svg";

/** Full-colour icons that keep their own colours in light and dark (sources + licences: assets/icons/LICENSES.md). */
const BRAND_ICONS = {
  "engine-postgres": postgres,
  "engine-mysql": mysql,
  "engine-mongo": mongo,
  "engine-redis": redis,
  "storage-s3": s3,
  "format-sql": sql,
  "format-json": json,
  "format-csv": csv,
  "format-prisma": prisma,
  "format-text": text,
  folder,
  "folder-open": folderOpen,
  "folder-db": folderDb,
} as const;

export type BrandIconName = keyof typeof BRAND_ICONS;

/** The one brand-icon size (px). All sources are normalised to a square viewBox so they fill the same box. */
export const BRAND_ICON_SIZE = 16;

export interface BrandIconProps {
  name: BrandIconName;
  /** Accessible name; omit when a visible label already says it. */
  label?: string;
}

export function BrandIcon({ name, label }: BrandIconProps) {
  return (
    <img
      className="ed-brand-icon"
      data-brand={name}
      src={BRAND_ICONS[name]}
      width={BRAND_ICON_SIZE}
      height={BRAND_ICON_SIZE}
      alt={label ?? ""}
      aria-hidden={label ? undefined : true}
      draggable={false}
    />
  );
}
