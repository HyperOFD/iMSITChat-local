export interface Outgoing {
  sender_id: number;
  dialog_id: number;
  client_id: string;
  body: string;
  created_at: string;
  photo?: File;
  error?: string;
}

// IndexedDB generates this number inside the insert transaction. Unlike a
// device timestamp it preserves order even if the system clock changes.
export type Queued = Outgoing & { seq: number };
