export type Locale = "en" | "ja";

export interface LocalizedText {
  readonly en: string;
  readonly ja: string;
}

export interface InitialLocaleInput {
  readonly explicitLocale?: Locale;
  readonly locationHref?: string;
  readonly documentElement?: HTMLElement | null;
}

export const DEFAULT_LOCALE: Locale = "en";

const FALLBACK_BASE_URL = "http://localhost/";
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const parseSafeLocationUrl = (locationHref: string | undefined): URL | undefined => {
  if (!locationHref || CONTROL_CHARS.test(locationHref)) return undefined;
  const trimmed = locationHref.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return undefined;
    const rawPathPart = trimmed.split(/[?#]/, 1)[0] ?? "";
    if (rawPathPart.includes("\\")) return undefined;
    try {
      const parsed = new URL(trimmed, FALLBACK_BASE_URL);
      if (parsed.origin !== "http://localhost") return undefined;
      if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) return undefined;
      return parsed;
    } catch {
      return undefined;
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  const afterScheme = trimmed.slice(parsed.protocol.length + 2);
  const pathStart = afterScheme.search(/[/?#\\]/);
  if (pathStart >= 0) {
    const rawPathPart = afterScheme.slice(pathStart).split(/[?#]/, 1)[0] ?? "";
    if (rawPathPart.includes("\\") || rawPathPart.startsWith("//")) return undefined;
  }
  if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) return undefined;
  return parsed;
};

export const isLocale = (value: string): value is Locale =>
  value === "en" || value === "ja";

export const pickText = (locale: Locale, text: LocalizedText): string =>
  locale === "ja" ? text.ja : text.en;

export const parseLocaleQuery = (locationHref: string | undefined): Locale | undefined => {
  const parsed = parseSafeLocationUrl(locationHref);
  if (!parsed) return undefined;
  const raw = parsed.searchParams.get("lang");
  if (raw === null) return undefined;
  const normalized = raw.trim().toLowerCase();
  return isLocale(normalized) ? normalized : undefined;
};

export const resolveInitialLocale = (input: InitialLocaleInput): Locale => {
  if (input.explicitLocale !== undefined) return input.explicitLocale;
  const queryLocale = parseLocaleQuery(input.locationHref);
  if (queryLocale !== undefined) return queryLocale;
  const dataLocale = input.documentElement?.dataset.locale?.trim().toLowerCase();
  if (dataLocale === "ja") return "ja";
  const htmlLang = input.documentElement?.lang.trim().toLowerCase() ?? "";
  if (htmlLang.startsWith("ja")) return "ja";
  return DEFAULT_LOCALE;
};

export const buildLocaleUrl = (locationHref: string, nextLocale: Locale): string | undefined => {
  const parsed = parseSafeLocationUrl(locationHref);
  if (!parsed) return undefined;
  parsed.searchParams.set("lang", nextLocale);
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
};
