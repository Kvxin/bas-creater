import app from "./app";
import arrayClone from "./arrayClone";
import commands from "./commands";
import projects from "./projects";
import errors from "./errors";
import audio from "./audio";
import common from "./common";
import danmu from "./danmu";
import dialogs from "./dialogs";
import menus from "./menus";
import preview from "./preview";
import properties from "./properties";
import resources from "./resources";
import timeline from "./timeline";
import transitions from "./transitions";
import groups from "./groups";
import effects from "./effects";
import camera from "./camera";
import updates from "./updates";
import xmlImport from "./xmlImport";
import shapes from "./shapes";
import history from "./history";

/**
 * Aggregates every namespace module into the per-locale message tree consumed
 * by `createI18n`.
 *
 * To add a namespace: create `src/i18n/messages/<name>.ts` (see common.ts for
 * the required shape) and add it to the three locale objects below.
 *
 * `MessageSchema` is derived from the zh-CN tree and is what makes `t()` keys
 * type-checked across the whole app (see the module augmentation in
 * `src/i18n/index.ts`), so the three locale trees must stay structurally
 * identical — the per-namespace `typeof zhCN` annotations already guarantee it.
 */
export const messages = {
  "zh-CN": {
    history: history["zh-CN"],
    arrayClone: arrayClone["zh-CN"],
    commands: commands["zh-CN"],
    updates: updates["zh-CN"],
    xmlImport: xmlImport["zh-CN"],
    shapes: shapes["zh-CN"],
    effects: effects["zh-CN"],
    groups: groups["zh-CN"],
    camera: camera["zh-CN"],
    common: common["zh-CN"],
    app: app["zh-CN"],
    projects: projects["zh-CN"],
    errors: errors["zh-CN"],
    danmu: danmu["zh-CN"],
    resources: resources["zh-CN"],
    properties: properties["zh-CN"],
    timeline: timeline["zh-CN"],
    transitions: transitions["zh-CN"],
    preview: preview["zh-CN"],
    audio: audio["zh-CN"],
    menus: menus["zh-CN"],
    dialogs: dialogs["zh-CN"]
  },
  en: {
    history: history.en,
    arrayClone: arrayClone.en,
    commands: commands.en,
    updates: updates.en,
    xmlImport: xmlImport.en,
    shapes: shapes.en,
    effects: effects.en,
    groups: groups.en,
    camera: camera.en,
    common: common.en,
    app: app.en,
    projects: projects.en,
    errors: errors.en,
    danmu: danmu.en,
    resources: resources.en,
    properties: properties.en,
    timeline: timeline.en,
    transitions: transitions.en,
    preview: preview.en,
    audio: audio.en,
    menus: menus.en,
    dialogs: dialogs.en
  },
  ja: {
    history: history.ja,
    arrayClone: arrayClone.ja,
    commands: commands.ja,
    updates: updates.ja,
    xmlImport: xmlImport.ja,
    shapes: shapes.ja,
    effects: effects.ja,
    groups: groups.ja,
    camera: camera.ja,
    common: common.ja,
    app: app.ja,
    projects: projects.ja,
    errors: errors.ja,
    danmu: danmu.ja,
    resources: resources.ja,
    properties: properties.ja,
    timeline: timeline.ja,
    transitions: transitions.ja,
    preview: preview.ja,
    audio: audio.ja,
    menus: menus.ja,
    dialogs: dialogs.ja
  }
};

export type MessageSchema = (typeof messages)["zh-CN"];
