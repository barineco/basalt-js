import { mountDomProjection, type DomProjection } from "@barineco/basalt-dom";
import {
  createEffect,
  createRoot,
  createSignal,
  onCleanup,
} from "@barineco/basalt-reactive";
import { asyncFailureDemo } from "../examples/async-failure/index.tsx";
import { batchProjectionDemo } from "../examples/batch-projection/index.tsx";
import { contextRecoveryDemo } from "../examples/context-recovery/index.tsx";
import { delegatedEventDemo } from "../examples/delegated-event/index.tsx";
import {
  buildLocaleUrl,
  pickText,
  resolveInitialLocale,
  type Locale,
  type LocalizedText,
} from "../examples/i18n.ts";
import { ownerCleanupDemo } from "../examples/owner-cleanup/index.tsx";
import {
  attachDemoView,
  DEMO_GROUP_LABELS,
  DEMO_GROUPS,
  type DemoDefinition,
  type DemoMountContext,
  type DemoMountHandle,
} from "../examples/shared.ts";
import { signalMemoDemo } from "../examples/signal-memo/index.tsx";
import { typedEventRejectionDemo } from "../examples/typed-event-rejection/index.tsx";
import { untrackReadDemo } from "../examples/untrack-read/index.tsx";

const REPO_URL = "https://github.com/barineco/basalt-js";
const VERSION = "0.1.1";

interface SiteText {
  readonly title: LocalizedText;
  readonly railAria: LocalizedText;
  readonly languageAria: LocalizedText;
  readonly navIndex: LocalizedText;
  readonly navCollapse: LocalizedText;
  readonly navAria: LocalizedText;
  readonly resetAll: LocalizedText;
  readonly heading: LocalizedText;
  readonly lead: LocalizedText;
  readonly footerLicense: LocalizedText;
  readonly footerRepo: LocalizedText;
}

const SITE_TEXT: SiteText = {
  title: {
    en: "BasaltJS: Reactive primitives",
    ja: "BasaltJS サンプル",
  },
  railAria: {
    en: "Site navigation",
    ja: "ナビゲーション",
  },
  languageAria: {
    en: "Display language",
    ja: "表示言語",
  },
  navIndex: {
    en: "Index",
    ja: "目次",
  },
  navCollapse: {
    en: "Collapse",
    ja: "閉じる",
  },
  navAria: {
    en: "Examples",
    ja: "サンプル一覧",
  },
  resetAll: {
    en: "Reset all",
    ja: "すべてリセット",
  },
  heading: {
    en: "Reactive primitives, made observable.",
    ja: "状態を見渡すリアクティブ",
  },
  lead: {
    en: "Eight compiled JSX browser examples running on one shared DOM projection, showing fine-grained updates, deterministic ownership cleanup, and typed boundary outcomes.",
    ja: "1 つの共有 DOM ランタイム上で動く、コンパイル済み JSX の 8 つのサンプルです。細かな差分更新や Owner 単位の確実なクリーンアップ、型付きの拒否と失敗を追跡できます。",
  },
  footerLicense: {
    en: "MIT License",
    ja: "MIT ライセンス",
  },
  footerRepo: {
    en: "github.com/barineco/basalt-js",
    ja: "github.com/barineco/basalt-js",
  },
};

interface PackageOverview {
  readonly name: string;
  readonly summary: LocalizedText;
}

const PACKAGES: readonly PackageOverview[] = [
  {
    name: "@barineco/basalt-reactive",
    summary: {
      en: "Fine-grained signals, memos, effects, owner trees, contexts, and atomic batching.",
      ja: "Signal・Memo・Effect、Owner による寿命管理、Context、バッチ更新を提供するコアパッケージ。",
    },
  },
  {
    name: "@barineco/basalt-dom",
    summary: {
      en: "One-way DOM projection, delegated document events, typed event rejection, and request adapters.",
      ja: "一方向の DOM 更新、イベント委譲、型付き拒否、非同期アダプタを提供するパッケージ。",
    },
  },
  {
    name: "@barineco/basalt-compiler",
    summary: {
      en: "JSX and TSX compiler emitting direct @barineco/basalt-dom runtime calls.",
      ja: "JSX / TSX を @barineco/basalt-dom のランタイム呼び出しへ直接変換するコンパイラ。",
    },
  },
];

export const DEMO_EXAMPLES: readonly DemoDefinition[] = [
  signalMemoDemo,
  untrackReadDemo,
  batchProjectionDemo,
  ownerCleanupDemo,
  contextRecoveryDemo,
  delegatedEventDemo,
  typedEventRejectionDemo,
  asyncFailureDemo,
];

export interface MountDemoSiteOptions {
  readonly initialLocale?: Locale;
  readonly locationHref?: string;
  readonly replaceUrl?: (nextUrl: string) => void;
}

export interface DemoSiteSession {
  readonly dispose: () => void;
  readonly projection: DomProjection;
}

export interface PageHideEventLike {
  readonly persisted: boolean;
}

export interface PageHideTarget {
  addEventListener(type: "pagehide", listener: (event: PageHideEventLike) => void): void;
  removeEventListener(type: "pagehide", listener: (event: PageHideEventLike) => void): void;
}

export const attachPageHideDisposal = (target: PageHideTarget, dispose: () => void): void => {
  const onPageHide = (event: PageHideEventLike): void => {
    if (event.persisted) return;
    target.removeEventListener("pagehide", onPageHide);
    dispose();
  };
  target.addEventListener("pagehide", onPageHide);
};

export const mountDemoSiteSession = (root: HTMLElement, options?: MountDemoSiteOptions): DemoSiteSession => {
  let sessionDisposed = false;
  let rootDispose: () => void = () => undefined;

  const projection = createRoot(cleanup => {
    rootDispose = cleanup;
    const ownerDocument = root.ownerDocument ?? document;
    const ownerWindow = ownerDocument.defaultView;
    const sharedProjection = mountDomProjection({ document: ownerDocument });

    let trackedHref = options?.locationHref;
    const startingLocale = resolveInitialLocale({
      explicitLocale: options?.initialLocale,
      locationHref: trackedHref ?? ownerWindow?.location.href,
      documentElement: ownerDocument.documentElement,
    });
    const [locale, setLocale] = createSignal<Locale>(startingLocale);
    const t = (text: LocalizedText): string => pickText(locale(), text);

    createEffect(() => {
      const currentLocale = locale();
      ownerDocument.documentElement.lang = currentLocale;
      ownerDocument.title = pickText(currentLocale, SITE_TEXT.title);
    });

    const [navOpen, setNavOpen] = createSignal(false);

    const handles: DemoMountHandle[] = [];
    const containers = new Map<string, HTMLDivElement>();

    const updateUrl = (nextUrl: string): void => {
      if (options?.replaceUrl) {
        options.replaceUrl(nextUrl);
        return;
      }
      if (!ownerWindow) return;
      try {
        ownerWindow.history.replaceState(null, "", nextUrl);
      } catch {
        return;
      }
    };

    const selectLocale = (nextLocale: Locale): void => {
      if (locale() === nextLocale) return;
      setLocale(nextLocale);
      const baseHref = options?.locationHref !== undefined ? trackedHref : ownerWindow?.location.href;
      if (baseHref !== undefined) {
        const nextUrl = buildLocaleUrl(baseHref, nextLocale);
        if (nextUrl !== undefined) {
          if (options?.locationHref !== undefined) {
            trackedHref = nextUrl;
          }
          updateUrl(nextUrl);
        }
      }
    };

    const mountContext: DemoMountContext = {
      locale,
    };

    const railActions = {
      setEnglish: (): void => selectLocale("en"),
      setJapanese: (): void => selectLocale("ja"),
      resetAll: (): void => {
        for (const handle of handles) {
          handle.reset();
        }
      },
      toggleNav: (): void => {
        setNavOpen(!navOpen());
      },
      closeNav: (): void => {
        if (navOpen()) setNavOpen(false);
      },
    };

    onCleanup(() => {
      sessionDisposed = true;
    });

    root.replaceChildren();

    attachDemoView(
      root,
      <div class="site-layout">
        <aside class="index-rail" aria-label={t(SITE_TEXT.railAria)}>
          <div class="rail-header">
            <div class="rail-brand-row">
              <span class="rail-brand">BasaltJS</span>
              <span class="rail-version">{VERSION}</span>
            </div>
            <div class="rail-links-row">
              <a class="rail-repo" href={REPO_URL} rel="noopener noreferrer">GitHub</a>
              <div class="locale-switch" role="group" aria-label={t(SITE_TEXT.languageAria)}>
                <button
                  type="button"
                  class="locale-button"
                  data-action="set-locale-en"
                  aria-pressed={locale() === "en" ? "true" : "false"}
                  classList={{ "is-active": locale() === "en" }}
                  onClick={railActions.setEnglish}
                >
                  EN
                </button>
                <span class="locale-sep" aria-hidden="true">/</span>
                <button
                  type="button"
                  class="locale-button"
                  data-action="set-locale-ja"
                  aria-pressed={locale() === "ja" ? "true" : "false"}
                  classList={{ "is-active": locale() === "ja" }}
                  onClick={railActions.setJapanese}
                >
                  JA
                </button>
              </div>
              <button
                type="button"
                class="rail-toggle"
                data-action="toggle-nav"
                aria-expanded={navOpen() ? "true" : "false"}
                onClick={railActions.toggleNav}
              >
                {navOpen() ? t(SITE_TEXT.navCollapse) : t(SITE_TEXT.navIndex)}
              </button>
            </div>
          </div>

          <nav class="rail-nav" aria-label={t(SITE_TEXT.navAria)} classList={{ "is-open": navOpen() }}>
            {DEMO_GROUPS.map(group => {
              const items = DEMO_EXAMPLES.filter(example => example.group === group);
              const groupLabel = DEMO_GROUP_LABELS[group];
              return (
                <div class="rail-group">
                  <p class="rail-group-label">{t(groupLabel)}</p>
                  <ul class="rail-list">
                    {items.map(example => (
                      <li>
                        <a
                          class="rail-link"
                          href={`#${example.id}`}
                          onClick={railActions.closeNav}
                        >
                          <span class="rail-index">{example.index}</span>
                          <span>{t(example.title)}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </nav>

          <div class="rail-footer" classList={{ "is-open": navOpen() }}>
            <button type="button" class="reset-all-button" data-action="reset-all" onClick={railActions.resetAll}>
              {t(SITE_TEXT.resetAll)}
            </button>
          </div>
        </aside>

        <div class="site-main">
          <header class="masthead">
            <p class="eyebrow">BasaltJS / {VERSION}</p>
            <h1>{t(SITE_TEXT.heading)}</h1>
            <p class="lead">{t(SITE_TEXT.lead)}</p>
            <dl class="package-list">
              {PACKAGES.map(pkg => (
                <div class="package-row">
                  <dt>{pkg.name}</dt>
                  <dd>{t(pkg.summary)}</dd>
                </div>
              ))}
            </dl>
          </header>

          <main class="demo-list">
            {DEMO_EXAMPLES.map(example => {
              const groupLabel = DEMO_GROUP_LABELS[example.group];
              return (
                <section class="demo-row" id={example.id} data-example={example.id}>
                  <div class="demo-meta">
                    <p class="demo-kicker">
                      <span class="demo-index">{example.index}</span>
                      <span>{t(groupLabel)}</span>
                    </p>
                    <h2>{t(example.title)}</h2>
                    <p class="demo-description">{t(example.description)}</p>
                    <p class="demo-primitives">{example.primitives.join(", ")}</p>
                  </div>
                  <div class="demo-stage">
                    <div
                      class="demo-content"
                      ref={element => {
                        containers.set(example.id, element);
                      }}
                    />
                  </div>
                </section>
              );
            })}
          </main>

          <footer class="site-footer">
            <span>{t(SITE_TEXT.footerLicense)}</span>
            <a href={REPO_URL} rel="noopener noreferrer">{t(SITE_TEXT.footerRepo)}</a>
          </footer>
        </div>
      </div>,
    );

    for (const example of DEMO_EXAMPLES) {
      const container = containers.get(example.id);
      if (!container) {
        throw new Error(`Missing mount container for example: ${example.id}`);
      }
      const handle = createRoot(() => example.mount(container, mountContext));
      handles.push(handle);
    }

    return sharedProjection;
  });

  const dispose = (): void => {
    if (sessionDisposed) return;
    sessionDisposed = true;
    rootDispose();
  };

  return { dispose, projection };
};

export const mountDemoSite = (root: HTMLElement, options?: MountDemoSiteOptions): () => void =>
  mountDemoSiteSession(root, options).dispose;

if (typeof document !== "undefined") {
  const appRoot = document.getElementById("app");
  if (appRoot) {
    const disposeOnUnload = mountDemoSite(appRoot);
    if (typeof window !== "undefined") {
      attachPageHideDisposal(window, disposeOnUnload);
    }
  }
}
