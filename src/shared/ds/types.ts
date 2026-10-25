import type { ReactNode } from "react";

/** Spec §3.4 roles. */
export type Tone = "neutral" | "accent" | "success" | "warning" | "destructive";
/** Icon name (see Icon) or any React node. */
export type IconRef = string | ReactNode;
export type Env = "development" | "staging" | "production";
export type Engine = "postgres" | "mysql" | "mongo" | "redis";
export type ControlSize = "sm" | "md" | "lg";
