import { useCallback } from "react";
import { save as nativeSave } from "@tauri-apps/plugin-dialog";
import { toCsv } from "../../shared/resultSet";
import { saveToFile } from "./aiApi";
import { useTranslation } from "../../hooks/useTranslation";
import { useToast } from "../../shared/ui/Toast";
import type { QueryResult } from "../../shared/types";

/** Saves the console's current result set as a CSV file chosen through the native dialog. */
export function useExportResults(result: QueryResult | null) {
  const { toast } = useToast();
  const { t } = useTranslation();

  return useCallback(async () => {
    if (!result || result.rows.length === 0) return;

    const csvContent = toCsv(result.columns, result.rows);

    try {
      // Trigger Tauri Native Save Dialog
      const filePath = await nativeSave({
        defaultPath: `query_results.csv`,
        filters: [
          { name: "CSV", extensions: ["csv"] },
          { name: "All Files", extensions: ["*"] },
        ],
      });

      if (!filePath) return;

      // Invoke save_to_file Tauri backend command
      await saveToFile(filePath, csvContent);

      const fileName = filePath.split(/[/\\]/).pop() ?? filePath;
      toast(t("sqlExportSuccess").replace("{file}", fileName), "success");
    } catch (e) {
      toast(t("sqlExportFailed").replace("{error}", String(e)), "error");
    }
  }, [result, toast, t]);
}
