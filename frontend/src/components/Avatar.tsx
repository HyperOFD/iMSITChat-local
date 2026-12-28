import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { fetchAvatar, type Peer } from "../api/client";
import type { Store } from "../offline/store";

interface ImageEntry {
  controller: AbortController;
  readers: Set<(url: string) => void>;
  url?: string;
}

// Share a single request and object URL between the header, row and messages.
// The cache belongs to one workspace and never spans account changes.
function createLoader(store: Store | undefined, offline: boolean) {
  const images = new Map<string, ImageEntry>();
  const generation = store?.generation;

  async function load(uid: number, id: string, entry: ImageEntry) {
    const { signal } = entry.controller;
    const active = () => !signal.aborted && generation === store?.generation;
    let blob = await store?.avatar(uid, id).catch(() => undefined);
    if (!blob && !offline && active()) {
      blob = await fetchAvatar(id, signal);
      if (active()) void store?.saveAvatar(uid, id, blob).catch(() => {});
    }
    if (!blob || !active()) return;
    const url = URL.createObjectURL(blob);
    entry.url = url;
    entry.readers.forEach((show) => show(url));
  }

  return (uid: number, id: string, show: (url: string) => void) => {
    let entry = images.get(id);
    if (!entry) {
      entry = { controller: new AbortController(), readers: new Set() };
      images.set(id, entry);
      // A missing image or an interrupted transfer leaves the initials visible.
      void load(uid, id, entry).catch(() => {});
    }
    entry.readers.add(show);
    if (entry.url) show(entry.url);
    return () => {
      entry.readers.delete(show);
      // Opening the profile moves the avatar from the header in the same commit.
      queueMicrotask(() => {
        if (entry.readers.size || images.get(id) !== entry) return;
        images.delete(id);
        entry.controller.abort();
        if (entry.url) URL.revokeObjectURL(entry.url);
      });
    };
  };
}

const Avatars = createContext<ReturnType<typeof createLoader> | null>(null);

export function AvatarProvider({
  store,
  offline,
  children,
}: {
  store?: Store;
  offline: boolean;
  children: ReactNode;
}) {
  const loader = useMemo(() => createLoader(store, offline), [store, offline]);
  return <Avatars.Provider value={loader}>{children}</Avatars.Provider>;
}

export function Avatar({ peer }: { peer: Peer }) {
  const { username, id, avatar_id } = peer;
  const subscribe = useContext(Avatars);
  const [image, setImage] = useState<{ id: string; url: string }>();
  useEffect(() => {
    if (!avatar_id) return;
    return subscribe?.(id, avatar_id, (url) =>
      setImage({ id: avatar_id, url }),
    );
  }, [subscribe, id, avatar_id]);
  return (
    <span
      aria-hidden="true"
      className={"avatar tone-" + (username.charCodeAt(0) % 4)}
    >
      {image && image.id === avatar_id ? (
        <img src={image.url} alt="" onError={() => setImage(undefined)} />
      ) : (
        username.slice(0, 2).toUpperCase()
      )}
    </span>
  );
}
