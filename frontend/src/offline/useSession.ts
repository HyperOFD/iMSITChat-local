import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  ApiError,
  changeSession,
  explain,
  type User,
} from "../api/client";
import { androidClient, networkAvailable } from "../platform";
import { openStore, type Store } from "./store";

export function useSession() {
  const [user, setUser] = useState<User | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState(false);
  const account = useRef<User | null>(null);
  const store = useRef<Store | undefined>(undefined);
  const probe = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const retry = useRef(() => {});
  const changing = useRef(false);
  const validated = useRef(false);

  const updateProfile = useCallback((next: User) => {
    const prior = account.current;
    if (prior?.id !== next.id || prior.username !== next.username) return;
    account.current = next;
    setUser(next);
    if (
      prior.display_name !== next.display_name ||
      prior.avatar_id !== next.avatar_id ||
      prior.status !== next.status
    )
      void store.current?.saveProfile(next).catch(() => setStorageError(true));
  }, []);

  const identify = useCallback(
    async (next: User | null) => {
      clearTimeout(timer.current);
      probe.current?.abort();
      probe.current = null;
      const prior = account.current;
      const changed =
        next?.id !== prior?.id || next?.username !== prior?.username;
      if (changed) changeSession();
      setError("");
      if (store.current && (changed || next?.role !== prior?.role)) {
        // Do not mount a different user's workspace until clearing has committed.
        changing.current = true;
        setUser(null);
        setLoading(true);
        try {
          await store.current.setAccount(next);
        } catch {
          store.current = undefined;
          setStorageError(true);
        } finally {
          changing.current = false;
        }
      }
      validated.current = networkAvailable();
      if (!changed && next && next.role === prior?.role) updateProfile(next);
      else {
        account.current = next;
        setUser(next);
      }
      setConfirmed(!!next && validated.current);
      setLoading(false);
    },
    [updateProfile],
  );

  const logout = useCallback(() => {
    void identify(null);
    location.hash = "/login";
  }, [identify]);

  useEffect(() => {
    let live = true;
    let booting = true;
    let fallback: ReturnType<typeof setTimeout>;
    function disconnected() {
      validated.current = false;
      clearTimeout(fallback);
      setConfirmed(false);
      if (account.current) {
        setUser(account.current);
        setLoading(false);
      } else {
        setLoading(false);
        setError("Нет связи с сервером. Для первого входа нужно подключение.");
      }
      clearTimeout(timer.current);
      if (networkAvailable()) timer.current = setTimeout(restore, 4000);
    }
    async function restore() {
      if (!live || booting || probe.current || changing.current) return;
      clearTimeout(timer.current);
      if (!networkAvailable()) return disconnected();
      const controller = new AbortController();
      probe.current = controller;
      try {
        const me = await api<User>("/me", undefined, controller.signal);
        if (!controller.signal.aborted) {
          clearTimeout(fallback);
          await identify(me);
        }
      } catch (e) {
        if (controller.signal.aborted) return;
        if (e instanceof ApiError && e.status === 401) {
          clearTimeout(fallback);
          await identify(null);
        } else if (androidClient) disconnected();
        else {
          setLoading(false);
          setError(explain(e));
        }
      } finally {
        if (probe.current === controller) probe.current = null;
      }
    }
    function checkAccess() {
      if (booting || changing.current) return;
      if (!networkAvailable()) {
        probe.current?.abort();
        probe.current = null;
        disconnected();
      } else if (!validated.current) void restore();
    }
    function failed() {
      // Back off even when /me works but another endpoint is failing.
      if (account.current && !booting && !changing.current) disconnected();
    }
    retry.current = () => {
      setLoading(true);
      setError("");
      void restore();
    };
    async function boot() {
      if (androidClient) {
        try {
          const db = await openStore();
          const saved = await db.account();
          if (!live) return;
          store.current = db;
          if (saved) {
            account.current = saved;
            // Let a prompt /me rejection or account change win before showing
            // an old profile. Slow network requests never block local reading.
            fallback = setTimeout(() => {
              setUser(saved);
              setLoading(false);
            }, 350);
          }
        } catch {
          setStorageError(true);
        }
      }
      booting = false;
      void restore();
    }
    window.addEventListener("session-ended", logout);
    if (androidClient) {
      window.addEventListener("imsit-visibility", checkAccess);
      window.addEventListener("imsit-server", checkAccess);
      window.addEventListener("imsit-network-error", failed);
      window.addEventListener("offline", failed);
      window.addEventListener("online", restore);
    }
    void boot();
    return () => {
      live = false;
      clearTimeout(fallback);
      clearTimeout(timer.current);
      probe.current?.abort();
      window.removeEventListener("session-ended", logout);
      window.removeEventListener("imsit-visibility", checkAccess);
      window.removeEventListener("imsit-server", checkAccess);
      window.removeEventListener("imsit-network-error", failed);
      window.removeEventListener("offline", failed);
      window.removeEventListener("online", restore);
    };
  }, [identify, logout]);

  return {
    user,
    confirmed,
    loading,
    error,
    storageError,
    store: store.current,
    restore: () => retry.current(),
    identify,
    updateProfile,
    logout,
  };
}
