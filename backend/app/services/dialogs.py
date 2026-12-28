from app.core.errors import Problem, unavailable
from app.repositories import store
from app.schemas.chat import DialogView, History, Receipt, SavedMessage


def is_member(dialog, uid):
    return dialog is not None and uid in (dialog.first_id, dialog.second_id)


async def accessible(db, dialog_id, uid, *, lock=False):
    dialog = await store.fetch_dialog(db, dialog_id, lock=lock)
    if not is_member(dialog, uid):
        raise unavailable()
    return dialog


async def contacts(db, uid):
    return await store.contacts(db, uid)


async def listing(db, uid, dialog_id=None):
    rows = await store.dialog_rows(db, uid, dialog_id)
    return [DialogView(id=d.id, peer=u, last_message=m, receipts=d.receipts) for d, u, m in rows]


async def start(db, uid, peer_id):
    if uid == peer_id:
        raise Problem(422, "self_dialog", "Выберите другого собеседника.")
    if await store.user_by_id(db, peer_id) is None:
        raise Problem(404, "user_not_found", "Пользователь не найден.")
    dialog = await store.get_pair(db, *sorted((uid, peer_id)))
    (row,) = await listing(db, uid, dialog.id)
    await db.commit()
    return row


async def history(db, uid, did, before, limit):
    await accessible(db, did, uid)
    rows = await store.history_rows(db, did, before, limit + 1)
    return History(items=list(reversed(rows[:limit])), has_more=len(rows) > limit)


async def send(db, uid, did, draft):
    # Serialize writers in this dialog so message IDs follow commit order.
    dialog = await accessible(db, did, uid, lock=True)
    if draft.client_id is not None:
        existing = await store.message_by_operation(db, did, uid, draft.client_id)
        if existing is not None:
            if existing.uploads or existing.body != draft.body:
                raise Problem(
                    409, "message_conflict", "С этим ключом уже отправлено другое сообщение."
                )
            return dialog, SavedMessage.model_validate(existing), False
    message = store.add_message(db, did, uid, draft.body, client_id=draft.client_id)
    await db.commit()
    return dialog, SavedMessage.model_validate(message), True


async def acknowledge(db, uid, did, update):
    # The dialog lock also serializes the first acknowledgement from several devices.
    dialog = await accessible(db, did, uid, lock=True)
    peer_id = dialog.second_id if dialog.first_id == uid else dialog.first_id
    ids = {update.delivered_id, update.read_id} - {None}
    if not ids or await store.incoming_ids(db, did, peer_id, ids) != ids:
        raise Problem(422, "invalid_receipt", "Укажите входящее сообщение из этого диалога.")

    current = await store.receipt(db, did, uid)
    delivered = max(ids)
    if current is None:
        current = store.add_receipt(db, did, uid, delivered, update.read_id)
    else:
        read = max(current.read_id or 0, update.read_id or 0)
        if delivered <= current.delivered_id and read == (current.read_id or 0):
            return dialog, Receipt.model_validate(current), False
        current.delivered_id = max(current.delivered_id, delivered)
        current.read_id = read or None
    await db.commit()
    return dialog, Receipt.model_validate(current), True
