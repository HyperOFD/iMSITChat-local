import { ServerSettings } from "./components/ServerSettings";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/lora/wght.css";
import "./styles.css";
import { useSession } from "./offline/useSession";
import { SiteHeader, ErrorBox } from "./components/UI";
import { Auth } from "./pages/Auth";
import { Workspace } from "./pages/Workspace";

function App() {
  const {
    user,
    confirmed,
    loading,
    error,
    storageError,
    store,
    restore,
    identify,
    logout,
  } = useSession();
  const [route, setRoute] = useState(location.hash.slice(1));
  useEffect(() => {
    const navigate = () => setRoute(location.hash.slice(1));
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  useEffect(() => {
    if (loading || error) return;
    const allowed = user
      ? /^\/dialogs(?:\/\d+)?$/.test(route) ||
        route === "/new" ||
        (route === "/admin" && user.role === "admin")
      : ["/register", "/login"].includes(route);
    if (!allowed) location.replace("#" + (user ? "/dialogs" : "/login"));
  }, [route, user, loading, error]);
  if (loading || error)
    return (
      <>
        <SiteHeader />
        <main className="boot" aria-busy={loading}>
          {error ? (
            <>
              <h1>Не удалось подключиться</h1>
              <ErrorBox message={error} />
              <button className="secondary" onClick={restore}>
                Повторить
              </button>
            </>
          ) : (
            <p role="status">Подключение…</p>
          )}
          <ServerSettings />
        </main>
      </>
    );
  return user ? (
    <Workspace
      key={user.id + "-" + user.username}
      confirmed={confirmed}
      store={store}
      storageError={storageError}
      user={user}
      route={route}
      onLogout={logout}
    />
  ) : (
    <Auth
      key={route === "/register" ? "register" : "login"}
      register={route === "/register"}
      onLogin={(u) => {
        void identify(u);
        location.hash = "/dialogs";
      }}
    />
  );
}
createRoot(document.getElementById("root")!).render(<App />);
