/**
 * The stock boxes: every template's boxes and the Custom box starter. A visitor gets no "Steal
 * this!" button for a box whose only content is one of these, because the editor gives them the
 * same box already (src/steal.ts, isCustomBox). Shared by both editors, the content Worker and
 * the steal pages.
 */
import { stockHtml } from "../src/steal.js";
import { PRESETS, STARTER_BOX_HTML } from "./presets.js";

export const STOCK_HTML = stockHtml(Object.values(PRESETS).map((p) => p.layout), [STARTER_BOX_HTML]);
