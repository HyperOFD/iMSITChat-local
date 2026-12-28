import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { Moon, Sun } from "lucide-react";
import { androidClient } from "../platform";

type Theme = "light" | "dark";
const storageKey = "imsit.theme";
const nativeTheme = androidClient
  ? document.querySelector<HTMLMetaElement>('meta[name="imsit-theme"]')
  : null;
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
const ThemeContext = createContext<{
  theme: Theme;
  toggle: () => void;
} | null>(null);

function readTheme(): Theme | null {
  try {
    const saved = nativeTheme?.content || localStorage.getItem(storageKey);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Storage can be unavailable in an embedded browser.
  }
  return null;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [choice, setChoice] = useState(readTheme);
  const [dark, setDark] = useState(systemDark.matches);
  const theme = choice ?? (dark ? "dark" : "light");

  useLayoutEffect(() => {
    const sync = () => setDark(systemDark.matches);
    const restore = (e: StorageEvent) => {
      if (e.key === storageKey || e.key === null) setChoice(readTheme());
    };
    systemDark.addEventListener("change", sync);
    window.addEventListener("storage", restore);
    return () => {
      systemDark.removeEventListener("change", sync);
      window.removeEventListener("storage", restore);
    };
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute(
        "content",
        getComputedStyle(root).getPropertyValue("--canvas").trim(),
      );
  }, [theme]);

  function toggle() {
    const next = theme === "dark" ? "light" : "dark";
    setChoice(next);
    // WebView can defer flushing localStorage past a process restart.
    if (nativeTheme) {
      nativeTheme.content = next;
      void fetch("/_device/theme/" + next, {
        method: "POST",
        credentials: "omit",
      }).catch(() => {
        // The WebView also has the localStorage fallback below.
      });
    }
    try {
      localStorage.setItem(storageKey, next);
    } catch {
      // Keep the choice for this page even if storage is unavailable.
    }
  }

  return (
    <ThemeContext.Provider value={{ theme, toggle }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { theme, toggle } = useContext(ThemeContext)!;
  const label =
    theme === "dark" ? "Включить светлую тему" : "Включить тёмную тему";
  const Icon = theme === "dark" ? Sun : Moon;
  return (
    <button
      type="button"
      className={compact ? "icon-btn" : "settings-link"}
      aria-label={label}
      title={label}
      onClick={toggle}
    >
      <Icon size={compact ? 19 : 17} aria-hidden="true" />
      {!compact && label}
    </button>
  );
}
