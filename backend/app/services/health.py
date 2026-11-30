from app.repositories import store


async def check(db):
    await store.ping(db)
