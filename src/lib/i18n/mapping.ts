import { dsEn, dsVi } from "../../shared/ds/dsStrings";
import { shellEn, shellVi } from "./strings.shell";
import { connectionEn, connectionVi } from "./strings.connection";
import { backupEn, backupVi } from "./strings.backup";
import { objectEn, objectVi } from "./strings.object";
import { sqlEn, sqlVi } from "./strings.sql";
import { erEn, erVi } from "./strings.er";
import { compareEn, compareVi } from "./strings.compare";
import { agentEn, agentVi } from "./strings.agent";
import { settingsEn, settingsVi } from "./strings.settings";
import { updaterEn, updaterVi } from "./strings.updater";
import { enPart1 } from "./mapping.en.part1";
import { enPart2 } from "./mapping.en.part2";
import { viPart1 } from "./mapping.vi.part1";
import { viPart2 } from "./mapping.vi.part2";

export const translations = {
  en: {
    ...dsEn,
    ...shellEn,
    ...connectionEn,
    ...backupEn,
    ...objectEn,
    ...sqlEn,
    ...erEn,
    ...compareEn,
    ...agentEn,
    ...settingsEn,
    ...updaterEn,
    ...enPart1,
    ...enPart2,
  },
  vi: {
    ...dsVi,
    ...shellVi,
    ...connectionVi,
    ...backupVi,
    ...objectVi,
    ...sqlVi,
    ...erVi,
    ...compareVi,
    ...agentVi,
    ...settingsVi,
    ...updaterVi,
    ...viPart1,
    ...viPart2,
  },
} as const;

export type TranslationKey = keyof typeof translations.en;
