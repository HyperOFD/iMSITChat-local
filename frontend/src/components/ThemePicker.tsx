import { useLayoutEffect, useState } from "react";
import { ChevronDown, Monitor, Moon, Sun } from "lucide-react";

type Theme = "system" | "light" | "dark";
const storageKey = "imsit.theme";
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
const themes = {
  system: { label: "Системная тема", icon: Monitor },
  light: { label: "Светлая тема", icon: Sun },
  dark: { label: "Тёмная тема", icon: Moon },
} as const;

function readTheme(): Theme {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Storage can be unavailable in an embedded browser.
  }
  return "system";
}

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme =
    theme === "system" ? (systemDark.matches ? "dark" : "light") : theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute(
      "content",
      getComputedStyle(root).getPropertyValue("--canvas").trim(),
    );
}

applyTheme(readTheme());

export function ThemePicker() {
  const [theme, setTheme] = useState(readTheme);
  useLayoutEffect(() => {
    const sync = () => applyTheme(theme);
    const restore = (e: StorageEvent) => {
      if (e.key === storageKey || e.key === null) setTheme(readTheme());
    };
    sync();
    systemDark.addEventListener("change", sync);
    window.addEventListener("storage", restore);
    return () => {
      systemDark.removeEventListener("change", sync);
      window.removeEventListener("storage", restore);
    };
  }, [theme]);

  const { label, icon: Icon } = themes[theme];
  return (
    <label className="theme-picker" title={label}>
      <Icon size={16} aria-hidden="true" />
      <span>{label}</span>
      <ChevronDown size={13} aria-hidden="true" />
      <select
        aria-label="Тема оформления"
        value={theme}
        onChange={(e) => {
          const next = e.target.value as Theme;
          setTheme(next);
          try {
            localStorage.setItem(storageKey, next);
          } catch {
            /* Apply for this page. */
          }
        }}
      >
        <option value="system">Системная тема</option>
        <option value="light">Светлая тема</option>
        <option value="dark">Тёмная тема</option>
      </select>
    </label>
  );
}
