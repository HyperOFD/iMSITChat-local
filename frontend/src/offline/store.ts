import type { Dialog, History, Message, User } from "../api/client";

const tables = ["state", "dialogs", "messages", "photos", "pending"];
const profile = "user";

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Запись прервана."));
  });
}

export async function openStore() {
  const token =
    document.querySelector<HTMLMetaElement>('meta[name="imsit-cache"]')
      ?.content ?? "local";
  const request = indexedDB.open("imsitchat-" + token, 1);
  request.onupgradeneeded = () => {
    for (const name of tables) request.result.createObjectStore(name);
  };
  const db = await result(request);
  db.onversionchange = () => db.close();
  return new Store(db);
}

// Only a completed REST traversal can advance head. A WS event or a dialog
// preview can arrive ahead of a missing page, even across a process restart.
export interface Progress {
  head: number;
  before?: number;
  target?: number;
}

export class Store {
  // Invalidate all earlier workers synchronously, including async image loads.
  generation = 0;
  constructor(private db: IDBDatabase) {}

  private read(name: string) {
    return this.db.transaction(name).objectStore(name);
  }

  account(): Promise<User | undefined> {
    return result(this.read("state").get(profile));
  }

  // Account changes and logout erase all tables together. IndexedDB orders
  // this transaction after any already submitted writes from the old session.
  async setAccount(user: User | null) {
    this.generation++;
    const tx = this.db.transaction(tables, "readwrite");
    const state = tx.objectStore("state");
    const request = state.get(profile);
    request.onsuccess = () => {
      const prior = request.result as User | undefined;
      if (!user || prior?.id !== user.id || prior.username !== user.username) {
        for (const name of tables) tx.objectStore(name).clear();
      }
      if (user) state.put(user, profile);
    };
    return committed(tx);
  }

  dialogs(): Promise<Dialog[]> {
    return result(this.read("dialogs").getAll());
  }

  progress(did: number): Promise<Progress | undefined> {
    return result(this.read("state").get(did));
  }

  private putMessages(tx: IDBTransaction, messages: Message[]) {
    const rows = tx.objectStore("messages");
    for (const msg of messages) {
      rows.put(msg, [msg.dialog_id, msg.id]);
      for (const { id } of msg.attachments ?? []) {
        const exists = tx.objectStore("photos").getKey(id);
        exists.onsuccess = () => {
          if (exists.result === undefined)
            tx.objectStore("pending").put(true, id);
        };
      }
    }
  }

  // A slow /dialogs response must not roll back a newer socket preview.
  async saveDialogs(list: Dialog[], replace = true) {
    const tx = this.db.transaction(tables, "readwrite");
    const dialogs = tx.objectStore("dialogs");
    if (replace) {
      const ids = new Set(list.map((d) => d.id));
      const keys = dialogs.getAllKeys();
      keys.onsuccess = () => {
        for (const key of keys.result)
          if (!ids.has(Number(key))) dialogs.delete(key);
      };
    }
    for (const d of list) {
      if (d.last_message) this.putMessages(tx, [d.last_message]);
      const old = dialogs.get(d.id);
      old.onsuccess = () => {
        const last = old.result?.last_message;
        dialogs.put(
          last && last.id > (d.last_message?.id ?? 0)
            ? { ...d, last_message: last }
            : d,
          d.id,
        );
      };
    }
    return committed(tx);
  }

  async saveMessages(did: number, items: Message[], progress?: Progress) {
    const tx = this.db.transaction(tables, "readwrite");
    this.putMessages(tx, items);
    if (progress) tx.objectStore("state").put(progress, did);
    const latest = items.at(-1);
    if (latest) {
      const dialogs = tx.objectStore("dialogs");
      const old = dialogs.get(did);
      old.onsuccess = () => {
        const row = old.result as Dialog | undefined;
        if (row && (row.last_message?.id ?? 0) < latest.id)
          dialogs.put({ ...row, last_message: latest }, did);
      };
    }
    return committed(tx);
  }

  // Include all records down to an existing viewport on reconnect, otherwise
  // return just one page. IDB keys use the same exclusive cursor as REST.
  history(did: number, before?: number, through?: number): Promise<History> {
    const range = IDBKeyRange.bound(
      [did, 0],
      [did, before ?? Infinity],
      false,
      true,
    );
    const cursor = this.read("messages").openCursor(range, "prev");
    return new Promise((resolve, reject) => {
      const items: Message[] = [];
      cursor.onerror = () => reject(cursor.error);
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (
          !row ||
          (items.length >= 40 && (!through || row.value.id < through))
        ) {
          resolve({ items: items.reverse(), has_more: !!row });
          return;
        }
        items.push(row.value);
        row.continue();
      };
    });
  }

  photo(id: number): Promise<Blob | undefined> {
    return result(this.read("photos").get(id));
  }

  async pendingPhotos() {
    return (await result(this.read("pending").getAllKeys())).map(Number);
  }

  savePhoto(id: number, blob: Blob) {
    const tx = this.db.transaction(["photos", "pending"], "readwrite");
    tx.objectStore("photos").put(blob, id);
    tx.objectStore("pending").delete(id);
    return committed(tx);
  }
}
