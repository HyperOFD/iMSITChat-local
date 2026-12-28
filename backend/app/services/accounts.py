from datetime import timedelta
from uuid import uuid4
from starlette.concurrency import run_in_threadpool
from app.core import security
from app.core.config import SESSION_SECONDS
from app.core.errors import Problem, unauthorized
from app.repositories import store
from app.schemas.chat import Account


async def register(db, credentials, *, role="user"):
    encoded = await run_in_threadpool(security.hasher.hash, credentials.password)
    user = await store.create_user(db, credentials.username, encoded, role)
    if user is None:
        raise Problem(409, "username_taken", "Это имя уже занято.")
    await db.commit()
    return user


async def login(db, credentials, previous_digest=None):
    user = await store.by_name(db, credentials.username)
    encoded = user.password_hash if user else security.DUMMY_HASH
    valid = await run_in_threadpool(security.verify_password, encoded, credentials.password)
    if not valid or user is None:
        raise Problem(401, "bad_credentials", "Неверное имя пользователя или пароль.")
    now = security.utcnow()
    token = security.new_token()
    await store.clear_expired(db, now)
    store.add_session(
        db, security.token_digest(token), user.id, now + timedelta(seconds=SESSION_SECONDS)
    )
    if previous_digest is not None:
        await store.remove_session(db, previous_digest)
    await db.commit()
    return user, token


async def authenticate(db, digest):
    row = await store.session_account(db, digest)
    if not security.session_live(row, security.utcnow()):
        raise unauthorized()
    return Account.model_validate(row)


def require_admin(user):
    if user.role != "admin":
        raise Problem(403, "admin_required", "Доступно только администратору.")


async def search(db, uid, query):
    return await store.find_people(db, uid, query.lower())


async def profile(db, uid):
    user = await store.user_by_id(db, uid)
    if user is None:
        raise Problem(404, "user_not_found", "Пользователь не найден.")
    return user


async def update_profile(db, uid, data):
    changes = data.model_dump(exclude_unset=True)
    if not changes:
        raise Problem(422, "validation", "Укажите имя или статус.")
    return await _save_profile(db, uid, changes)


async def set_avatar(db, uid, image: bytes | None):
    avatar_id = uuid4().hex if image is not None else None
    return await _save_profile(db, uid, {"avatar_id": avatar_id, "avatar_webp": image})


async def avatar(db, avatar_id):
    image = await store.avatar(db, avatar_id)
    if image is None:
        raise Problem(404, "not_found", "Фото профиля не найдено.")
    return image


async def _save_profile(db, uid, changes):
    user = await store.update_profile(db, uid, changes)
    if user is None:
        raise unauthorized()
    await db.commit()
    return user


async def admin_page(db, me, after):
    require_admin(me)
    return await store.users_page(db, after)


async def mark_seen(db, uid):
    await store.mark_seen(db, uid, security.utcnow())
    await db.commit()


async def logout(db, digest):
    await store.remove_session(db, digest)
    await db.commit()
