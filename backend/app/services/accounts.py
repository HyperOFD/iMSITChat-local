from datetime import timedelta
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


async def admin_page(db, me, after):
    require_admin(me)
    return await store.users_page(db, after)


async def mark_seen(db, uid):
    await store.mark_seen(db, uid, security.utcnow())
    await db.commit()


async def logout(db, digest):
    await store.remove_session(db, digest)
    await db.commit()
