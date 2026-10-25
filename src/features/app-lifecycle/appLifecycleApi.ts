import { invoke } from "@tauri-apps/api/core";

export const exitApp = () => invoke<void>("exit_app");
