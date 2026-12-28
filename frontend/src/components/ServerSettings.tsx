import { Settings2 } from "lucide-react";

import { androidClient } from "../platform";

export function ServerSettings() {
  if (!androidClient) return null;
  return (
    <a
      className="settings-link"
      href="imsitchat://server"
      aria-label="Адрес сервера"
    >
      <Settings2 size={15} aria-hidden="true" />
      Адрес сервера
    </a>
  );
}
