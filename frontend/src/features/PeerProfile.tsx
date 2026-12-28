import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { api, ApiError, explain, type Peer } from "../api/client";
import { ErrorBox, IconButton, ProfileIdentity } from "../components/UI";
import { useModal } from "./useModal";

export function PeerProfile({
  peer,
  offline,
  onClose,
}: {
  peer: Peer;
  offline: boolean;
  onClose: () => void;
}) {
  const { ref, close } = useModal();
  const [current, setCurrent] = useState<Peer>();
  const [error, setError] = useState("");

  // A chat may have been open since before the peer edited their status.
  useEffect(() => {
    setCurrent(undefined);
    if (offline) return;
    const controller = new AbortController();
    setError("");
    void api<Peer>("/users/" + peer.id, undefined, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setCurrent(result);
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof ApiError && reason.status === 404
              ? "Профиль недоступен на этом сервере."
              : explain(reason),
          );
      });
    return () => controller.abort();
  }, [offline, peer.id, peer.avatar_id]);

  const profile = current ?? peer;
  return (
    <dialog
      className="attachment-sheet"
      aria-label="Профиль собеседника"
      ref={ref}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="peer-profile">
        <div className="sheet-heading">
          <ProfileIdentity peer={profile} />
          <IconButton label="Закрыть" onClick={close}>
            <X size={19} />
          </IconButton>
        </div>
        <p dir="auto">{profile.status || "Статус не задан"}</p>
        <ErrorBox message={error} />
      </div>
    </dialog>
  );
}
