import { dsEnprimitives, dsViprimitives } from "./dsStrings.primitives";
import { dsEnoverlays, dsVioverlays } from "./dsStrings.overlays";
import { dsEndata, dsVidata } from "./dsStrings.data";

export const dsEn = { ...dsEnprimitives, ...dsEnoverlays, ...dsEndata };
export const dsVi = { ...dsViprimitives, ...dsVioverlays, ...dsVidata };
