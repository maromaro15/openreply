import { readState } from "./state";
import type { PhoneState } from "./types";

export type SaveResult = "ok" | "quota" | "error";

const names = (key: string) => ({ state: `ci:${key}:state`, db: `ci-photos-${key}` });
export const stateKeyName = (key: string) => names(key).state;
export const photoDbName = (key: string) => names(key).db;
const LANG_KEY = "ci:lang";

export function loadState(key: string): PhoneState {
  try {
    const raw = localStorage.getItem(names(key).state);
    return readState(raw ? JSON.parse(raw) : null);
  } catch {
    return readState(null);
  }
}

const isQuota = (e: unknown) =>
  e instanceof DOMException && (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED" || e.code === 22);

export function saveState(key: string, s: PhoneState): SaveResult {
  try {
    localStorage.setItem(names(key).state, JSON.stringify(s));
    return "ok";
  } catch (e) {
    return isQuota(e) ? "quota" : "error";
  }
}

export function loadLang(): "ar" | "fr" {
  try {
    return localStorage.getItem(LANG_KEY) === "fr" ? "fr" : "ar";
  } catch {
    return "ar";
  }
}

export function saveLang(l: "ar" | "fr") {
  try {
    localStorage.setItem(LANG_KEY, l);
  } catch {}
}
