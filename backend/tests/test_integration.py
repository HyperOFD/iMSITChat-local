import json
from sqlalchemy.exc import SQLAlchemyError
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4
import pytest
from starlette.websockets import WebSocketDisconnect

pytestmark = pytest.mark.integration
ORIGIN = "http://localhost:8080"
PASS = "a local test password"


def name():
    return "u_" + uuid4().hex[:12]


def create(client):
    data = {"username": name(), "password": PASS}
    client.cookies.clear()
    user = client.post("/api/register", json=data)
    assert user.status_code == 201, user.text
    result = client.post("/api/login", json=data)
    assert result.status_code == 200, result.text
    token = client.cookies["imsit_session"]
    client.cookies.clear()
    return user.json(), {"cookie": f"imsit_session={token}"}


def dialog(client, credential, peer):
    r = client.post("/api/dialogs", json={"peer_id": peer["id"]}, headers=credential)
    assert r.status_code == 200, r.text
    return r.json()["id"]


def test_registration_session_logout(client):
    data = {"username": name().upper(), "password": PASS}
    assert client.post("/api/register", json={**data, "role": "admin"}).status_code == 422
    user = client.post("/api/register", json=data).json()
    assert set(user) == {"id", "username", "role"}
    assert user["username"] == data["username"].lower() and user["role"] == "user"
    assert (
        client.post("/api/register", json={**data, "username": user["username"]}).status_code == 409
    )
    assert client.post("/api/login", json={**data, "password": "wrong-password"}).status_code == 401
    r = client.post("/api/login", json=data)
    assert (
        "httponly" in r.headers["set-cookie"].lower()
        and "samesite=strict" in r.headers["set-cookie"].lower()
    )
    token = client.cookies["imsit_session"]
    assert client.get("/api/me").json() == user
    assert client.post("/api/logout").status_code == 204
    assert client.get("/api/me", headers={"cookie": f"imsit_session={token}"}).status_code == 401


def test_public_profile_and_partial_updates(client):
    owner, auth = create(client)
    other, reader = create(client)
    dialog(client, reader, owner)
    path = "/api/me/profile"
    card = f"/api/users/{owner['id']}"
    public = {"id": owner["id"], "username": owner["username"]}

    updated = client.post(
        path, headers=auth, json={"display_name": " Ира ", "status": " На связи "}
    )
    assert updated.status_code == 200
    expected = {**public, "display_name": "Ира", "status": "На связи"}
    assert updated.json() == {**expected, "role": owner["role"]}
    assert client.get("/api/me", headers=auth).json() == updated.json()
    assert client.get("/api/users?q=" + owner["username"], headers=reader).json() == [expected]
    assert client.get(card, headers=reader).json() == expected

    client.post(path, headers=auth, json={"status": "Занята"})
    assert client.get("/api/dialogs", headers=reader).json()[0]["peer"] == {
        **expected,
        "status": "Занята",
    }
    client.post(path, headers=auth, json={"status": ""})
    assert client.get(card, headers=reader).json() == {**public, "display_name": "Ира"}
    assert client.post(path, headers=auth, json={"display_name": " "}).json() == owner
    assert client.get(card, headers=reader).json() == public
    assert client.get("/api/me", headers=reader).json() == other


def test_profile_requires_session_and_rejects_identity_changes(client):
    owner, auth = create(client)
    path = "/api/me/profile"
    assert client.get(f"/api/users/{owner['id']}").status_code == 401
    assert client.post(path, json={"status": "текст"}).status_code == 401
    assert client.get("/api/users/2147483647", headers=auth).status_code == 404
    for data in [
        {},
        {"status": "текст", "id": owner["id"] + 1},
        {"display_name": "Имя", "username": name()},
        {"role": "admin"},
        {"status": "я" * 141},
    ]:
        response = client.post(path, headers=auth, json=data)
        assert response.status_code == 422 and response.json()["error"]["code"] == "validation"
    assert client.get("/api/me", headers=auth).json() == owner


def test_emulator_login_and_websocket(client):
    origin = "http://10.0.2.2:8080"
    client.base_url = origin
    client.headers["origin"] = origin
    data = {"username": name(), "password": PASS}
    registration = client.post("/api/register", json=data)
    assert registration.status_code == 201
    assert client.post("/api/login", json=data).status_code == 200
    assert client.get("/api/me").json() == registration.json()
    with client.websocket_connect("ws://10.0.2.2:8080/api/events") as socket:
        assert socket.receive_json()["type"] == "heartbeat"
    assert client.post("/api/logout").status_code == 204
    assert client.get("/api/me").status_code == 401


def test_lan_network_change_without_restart(test_schema, monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import create_app

    monkeypatch.setenv("LAN_PORT", "8090")
    monkeypatch.setenv("LAN_HOST", "Laptop.local")
    data = {"username": name(), "password": PASS}
    with TestClient(create_app(), headers={"x-imsit-request": "1"}) as client:
        for host in ("192.168.0.25", "10.25.0.44", "172.20.10.2", "laptop.local"):
            origin = f"http://{host}:8090"
            client.base_url = origin
            client.headers["origin"] = origin
            if host == "192.168.0.25":
                registration = client.post("/api/register", json=data)
                assert registration.status_code == 201
            assert client.post("/api/login", json=data).status_code == 200
            assert client.get("/api/me").json() == registration.json()
            with client.websocket_connect(f"ws://{host}:8090/api/events") as socket:
                assert socket.receive_json()["type"] == "heartbeat"
            assert client.post("/api/logout").status_code == 204


def test_lan_origin_restrictions(test_schema, monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import create_app

    monkeypatch.setenv("LAN_PORT", "8080")
    home = "192.168.0.25:8080"
    with TestClient(create_app(), headers={"x-imsit-request": "1"}) as client:
        for host, origin in [
            (home, "http://192.168.0.26:8080"),
            (home, "http://localhost:8080"),
            (home, "http://192.168.0.25:8090"),
            (home, "https://192.168.0.25:8080"),
            (home, "null"),
            ("10.0.0.3:8090", "http://10.0.0.3:8090"),
            ("172.32.0.1:8080", "http://172.32.0.1:8080"),
            ("203.0.113.1:8080", "http://203.0.113.1:8080"),
            ("other.local:8080", "http://other.local:8080"),
            ("192.168.0.25.example.org:8080", "http://192.168.0.25.example.org:8080"),
        ]:
            client.headers["origin"] = origin
            response = client.post(f"http://{host}/api/login", json={})
            assert response.status_code == 403
            assert response.json()["error"]["code"] == "csrf"
            with pytest.raises(WebSocketDisconnect) as exc:
                with client.websocket_connect(f"ws://{host}/api/events"):
                    pass
            assert exc.value.code == 1008

        client.headers["origin"] = f"http://{home}"
        del client.headers["x-imsit-request"]
        response = client.post(f"http://{home}/api/login", json={})
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "csrf"
        assert "access-control-allow-origin" not in response.headers


def test_lan_is_opt_in(client):
    origin = "http://192.168.0.25:8080"
    client.headers["origin"] = origin
    assert client.post(f"{origin}/api/login", json={}).status_code == 403
    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect("ws://192.168.0.25:8080/api/events"):
            pass
    assert exc.value.code == 1008


def test_explicit_origin_list_excludes_emulator(test_schema, monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import create_app

    monkeypatch.setenv("ALLOWED_ORIGINS", ORIGIN)
    emulator = "http://10.0.2.2:8080"
    headers = {"origin": emulator, "x-imsit-request": "1"}
    with TestClient(create_app(), base_url=emulator, headers=headers) as client:
        response = client.post("/api/login", json={})
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "csrf"
        assert "access-control-allow-origin" not in response.headers
        with pytest.raises(WebSocketDisconnect) as exc:
            with client.websocket_connect("ws://10.0.2.2:8080/api/events"):
                pass
        assert exc.value.code == 1008


def test_concurrent_unordered_pair_and_paged_history(client):
    a, ha = create(client)
    b, hb = create(client)
    with ThreadPoolExecutor(max_workers=6) as pool:
        ids = list(
            pool.map(lambda i: dialog(client, ha if i % 2 else hb, b if i % 2 else a), range(8))
        )
    assert len(set(ids)) == 1
    path = f"/api/dialogs/{ids[0]}/messages"
    saved = []
    for sender, headers in [(a, ha), (b, hb), (a, ha)]:
        r = client.post(path, headers=headers, json={"body": "строка\nсообщения"})
        assert r.status_code == 201, r.text
        assert r.json()["sender_id"] == sender["id"] and r.json()["created_at"].endswith("Z")
        saved.append(r.json())
    page = client.get(path + "?limit=2", headers=hb).json()
    assert page == {"items": saved[1:], "has_more": True}
    assert client.get(path + "?before=" + str(saved[1]["id"]), headers=ha).json() == {
        "items": [saved[0]],
        "has_more": False,
    }
    assert client.get("/api/dialogs", headers=hb).json()[0]["last_message"] == saved[-1]
    assert client.post("/api/dialogs", headers=ha, json={"peer_id": a["id"]}).status_code == 422
    assert client.get("/api/users?q=" + b["username"], headers=ha).json() == [
        {"id": b["id"], "username": b["username"]}
    ]


def test_text_retries_are_atomic_and_legacy_posts_remain_distinct(client):
    a, ha = create(client)
    b, hb = create(client)
    path = f"/api/dialogs/{dialog(client, ha, b)}/messages"
    data = {"client_id": uuid4().hex, "body": "  повтор  "}

    with client.websocket_connect("/api/events", headers=hb) as ws:
        assert ws.receive_json()["type"] == "heartbeat"
        with ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(lambda _: client.post(path, headers=ha, json=data), range(6)))
        assert sorted(r.status_code for r in results) == [200] * 5 + [201]
        saved = results[0].json()
        assert all(r.json() == saved for r in results)
        assert saved["client_id"] == data["client_id"] and saved["sender_id"] == a["id"]
        assert saved["body"] == "повтор"
        assert ws.receive_json() == {"type": "message.created", "message": saved}
        retry = client.post(path, headers=ha, json={**data, "body": saved["body"]})
        assert retry.status_code == 200 and retry.json() == saved
        conflict = client.post(path, headers=ha, json={**data, "body": "изменено"})
        assert (
            conflict.status_code == 409 and conflict.json()["error"]["code"] == "message_conflict"
        )
        assert client.get(path, headers=hb).json()["items"] == [saved]
        assert client.get("/api/dialogs", headers=ha).json()[0]["last_message"] == saved

        # A legacy message must be the next event, with no duplicate notification in between.
        ids = {saved["id"]}
        for _ in range(2):
            legacy = client.post(path, headers=ha, json={"body": saved["body"]})
            assert legacy.status_code == 201 and "client_id" not in legacy.json()
            assert ws.receive_json() == {"type": "message.created", "message": legacy.json()}
            ids.add(legacy.json()["id"])
        assert len(ids) == 3


def test_operation_belongs_to_sender_and_dialog_across_message_types(client, tmp_path):
    client.app.state.media_dir = tmp_path
    _, ha = create(client)
    b, hb = create(client)
    c, _ = create(client)
    ab = f"/api/dialogs/{dialog(client, ha, b)}"
    ac = f"/api/dialogs/{dialog(client, ha, c)}"
    data = {"client_id": uuid4().hex}
    for key in ["", "A" * 32, "1" * 33, "0" * 31]:
        invalid = {"body": "текст", "client_id": key}
        assert client.post(ab + "/messages", headers=ha, json=invalid).status_code == 422
    for path, headers in [(ab, ha), (ab, hb), (ac, ha)]:
        result = client.post(path + "/messages", headers=headers, json={**data, "body": "текст"})
        assert result.status_code == 201
    for endpoint in ["/photos", "/files"]:
        conflict = client.post(ab + endpoint, headers=ha, data=data, files=photo_upload())
        assert conflict.status_code == 409 and conflict.json()["error"]["code"] == "upload_conflict"
    assert not list(tmp_path.iterdir())
    assert len(client.get(ab + "/messages", headers=hb).json()["items"]) == 2


def test_foreign_dialog_and_admin_privacy(client):
    from app.core.db import Sessions
    from app.models.entities import User

    _, ha = create(client)
    b, _ = create(client)
    outsider, hc = create(client)
    did = dialog(client, ha, b)

    async def promote():
        async with Sessions() as db:
            account = await db.get(User, outsider["id"])
            account.role = "admin"
            await db.commit()

    for role in ["user", "admin"]:
        admin = client.get("/api/admin/users", headers=hc)
        assert admin.status_code == (200 if role == "admin" else 403)
        if role == "admin":
            assert all(set(row) == {"id", "role", "username"} for row in admin.json())
        assert client.get("/api/dialogs", headers=hc).json() == []
        for key in [did, 2147483647]:
            path = f"/api/dialogs/{key}/messages"
            for r in (
                client.get(path, headers=hc),
                client.post(path, headers=hc, json={"body": "test"}),
            ):
                assert r.status_code == 404 and r.json()["error"]["code"] == "not_found"
        if role == "user":
            client.portal.call(promote)


def test_ws_delivery_two_tabs_and_outsider_exclusion(client):
    a, ha = create(client)
    b, hb = create(client)
    c, hc = create(client)
    ab = dialog(client, ha, b)
    ac = dialog(client, ha, c)
    with (
        client.websocket_connect("/api/events", headers=hb) as tab,
        client.websocket_connect("/api/events", headers=hb) as second,
        client.websocket_connect("/api/events", headers=hc) as outsider,
    ):
        for socket in (tab, second, outsider):
            assert socket.receive_json()["type"] == "heartbeat"
        r = client.post(f"/api/dialogs/{ab}/messages", json={"body": "private"}, headers=ha)
        for socket in (tab, second):
            assert socket.receive_json() == {"type": "message.created", "message": r.json()}
        receipt = client.post(
            f"/api/dialogs/{ab}/receipts", json={"read_id": r.json()["id"]}, headers=hb
        )
        for socket in (tab, second):
            assert socket.receive_json() == {"type": "receipt.updated", "receipt": receipt.json()}
        marker = client.post(
            f"/api/dialogs/{ac}/messages", json={"body": "marker"}, headers=ha
        ).json()
        assert outsider.receive_json()["message"] == marker
        assert client.post("/api/logout", headers=hb).status_code == 204
        for socket in (tab, second):
            with pytest.raises(WebSocketDisconnect) as exc:
                socket.receive_json()
            assert exc.value.code == 4401


def test_receipts_require_explicit_updates_and_reach_both_participants(client):
    a, ha = create(client)
    b, hb = create(client)
    did = dialog(client, ha, b)
    path = f"/api/dialogs/{did}/messages"
    url = f"/api/dialogs/{did}/receipts"
    first, last, reply = [
        client.post(path, headers=h, json={"body": "текст"}).json()["id"] for h in (ha, ha, hb)
    ]
    delivered = {"dialog_id": did, "user_id": b["id"], "delivered_id": first, "read_id": 0}
    read = {**delivered, "delivered_id": last, "read_id": last}
    reverse = {"dialog_id": did, "user_id": a["id"], "delivered_id": reply, "read_id": reply}
    with client.websocket_connect("/api/events", headers=ha) as sender:
        assert sender.receive_json()["type"] == "heartbeat"
        with client.websocket_connect("/api/events", headers=hb) as recipient:
            assert recipient.receive_json()["type"] == "heartbeat"
            assert sender.receive_json()["type"] == "activity.snapshot"
            assert len(client.get(path, headers=hb).json()["items"]) == 3
            assert client.get("/api/dialogs", headers=ha).json()[0]["receipts"] == []
            for headers, update, expected, changed in [
                (hb, {"delivered_id": first}, delivered, True),
                (hb, {"delivered_id": first}, delivered, False),
                (hb, {"read_id": last}, read, True),
                (hb, {"delivered_id": first, "read_id": first}, read, False),
                (ha, {"read_id": reply}, reverse, True),
            ]:
                result = client.post(url, headers=headers, json=update)
                assert result.status_code == 200 and result.json() == expected
                if changed:
                    for socket in (sender, recipient):
                        assert socket.receive_json() == {
                            "type": "receipt.updated",
                            "receipt": expected,
                        }
    for headers in [ha, hb]:
        assert client.get("/api/dialogs", headers=headers).json()[0]["receipts"] == [reverse, read]
    reopened = client.post("/api/dialogs", headers=hb, json={"peer_id": a["id"]})
    assert reopened.json()["receipts"] == [reverse, read]


def test_receipts_only_accept_incoming_messages_from_this_dialog(client):
    a, ha = create(client)
    b, hb = create(client)
    c, hc = create(client)
    ab = dialog(client, ha, b)
    ac = dialog(client, ha, c)
    url = f"/api/dialogs/{ab}/receipts"
    incoming, own, other = [
        client.post(f"/api/dialogs/{did}/messages", headers=h, json={"body": "x"}).json()["id"]
        for did, h in [(ab, ha), (ab, hb), (ac, ha)]
    ]
    data = {"delivered_id": incoming}
    assert client.post(url, json=data).status_code == 401
    assert client.post(url, headers=hc, json=data).status_code == 404
    for invalid in [
        {},
        {"read_id": own},
        {**data, "read_id": other},
        {"delivered_id": 2147483647},
        {"delivered_id": 0},
        {"read_id": True},
        {**data, "user_id": a["id"]},
    ]:
        assert client.post(url, headers=hb, json=invalid).status_code == 422
    assert client.get("/api/dialogs", headers=hb).json()[0]["receipts"] == []


def test_concurrent_receipts_preserve_highest_delivered_and_read(client):
    _, ha = create(client)
    b, hb = create(client)
    path = f"/api/dialogs/{dialog(client, ha, b)}"
    first, middle, last = [
        client.post(path + "/messages", headers=ha, json={"body": "x"}).json()["id"]
        for _ in range(3)
    ]
    updates = [{"delivered_id": last}, {"read_id": middle}, {"read_id": first}] * 2
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(
            pool.map(lambda d: client.post(path + "/receipts", headers=hb, json=d), updates)
        )
    assert all(r.status_code == 200 for r in results)
    (receipt,) = client.get("/api/dialogs", headers=ha).json()[0]["receipts"]
    assert receipt["delivered_id"] == last and receipt["read_id"] == middle


def test_expired_session_and_ws_origin(client):
    from app.core.db import Sessions
    from app.core.security import utcnow, token_digest
    from app.models.entities import LoginSession

    _, ha = create(client)
    b, hb = create(client)
    did = dialog(client, ha, b)

    async def expire():
        async with Sessions() as db:
            record = await db.get(LoginSession, token_digest(hb["cookie"].split("=", 1)[1]))
            record.expires_at = utcnow()
            await db.commit()

    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(
            "/api/events", headers={**hb, "origin": "http://invalid.local"}
        ):
            pass
    with client.websocket_connect("/api/events", headers=hb) as socket:
        assert socket.receive_json()["type"] == "heartbeat"
        client.portal.call(expire)
        assert (
            client.post(
                f"/api/dialogs/{did}/messages", headers=ha, json={"body": "after expiry"}
            ).status_code
            == 201
        )
        with pytest.raises(WebSocketDisconnect) as exc:
            socket.receive_json()
        assert exc.value.code == 4401
    assert client.get("/api/me", headers=hb).status_code == 401
    with (
        client.websocket_connect("/api/events", headers=hb) as socket,
        pytest.raises(WebSocketDisconnect),
    ):
        socket.receive_json()


def test_csrf_errors_and_rate_limit(client):
    for headers in [
        {"origin": "http://invalid.local"},
        {"origin": "http://10.0.2.2:8081"},
        {"origin": "http://10.0.2.2:8080", "x-imsit-request": ""},
        {"x-imsit-request": ""},
    ]:
        r = client.post("/api/login", json={}, headers=headers)
        assert r.status_code == 403 and r.json()["error"]["request_id"] == r.headers["x-request-id"]
        assert r.json()["error"]["code"] == "csrf"
    for _ in range(30):
        assert client.post("/api/login", json={}).status_code == 422
    r = client.post("/api/login", json={})
    assert r.status_code == 429 and r.json()["error"]["code"] == "rate_limit"


def test_private_presence_typing_timeout_and_last_seen(client):
    _, ha = create(client)
    b, hb = create(client)
    _, hc = create(client)
    did = dialog(client, ha, b)
    signal = {"type": "typing", "dialog_id": did, "active": True}
    with client.websocket_connect("/api/events", headers=ha) as alice:
        assert alice.receive_json()["activity"] == [
            {"dialog_id": did, "online": False, "typing": False, "last_seen_at": None}
        ]
        with client.websocket_connect("/api/events", headers=hc) as outsider:
            assert outsider.receive_json()["activity"] == []
            outsider.send_json(signal)
            with pytest.raises(WebSocketDisconnect) as forbidden:
                outsider.receive_json()
            assert forbidden.value.code == 1008

        with client.websocket_connect("/api/events", headers=hb) as bob:
            assert bob.receive_json()["activity"][0]["online"]
            assert alice.receive_json()["activity"][0]["online"]
            with client.websocket_connect("/api/events", headers=hb) as second:
                assert second.receive_json()["activity"][0]["online"]
                second.send_json(signal)
                assert alice.receive_json()["activity"][0]["typing"]
            # Closing the typing tab leaves the other tab online.
            activity = alice.receive_json()["activity"][0]
            assert activity["online"] and not activity["typing"]
            bob.send_json(signal)
            assert alice.receive_json()["activity"][0]["typing"]
            # Without a stop frame, the server times the indicator out.
            assert not alice.receive_json()["activity"][0]["typing"]

        offline = alice.receive_json()["activity"][0]
        assert not offline["online"] and offline["last_seen_at"] is not None
    with client.websocket_connect("/api/events", headers=ha) as reopened:
        assert reopened.receive_json()["activity"][0] == offline


@pytest.mark.parametrize("failure", [SQLAlchemyError, OSError])
def test_publish_failure_after_commit(client, monkeypatch, caplog, failure):
    _, sender = create(client)
    peer, recipient = create(client)
    did = dialog(client, sender, peer)
    path = f"/api/dialogs/{did}/messages"

    async def unavailable(dialog, message):
        raise failure("notification unavailable")

    monkeypatch.setattr(client.app.state.hub, "publish", unavailable)
    response = client.post(path, headers=sender, json={"body": "saved once"})
    assert response.status_code == 201
    assert response.json()["body"] == "saved once"
    assert client.get(path, headers=recipient).json()["items"] == [response.json()]
    assert {
        "event": "message_publish_failed",
        "request_id": response.headers["x-request-id"],
        "kind": failure.__name__,
    } in [
        json.loads(r.message)
        for r in caplog.records
        if r.name == "uvicorn.error" and r.levelname == "ERROR"
    ]


def test_ws_active_limit_releases_slot(client, monkeypatch):
    from app.realtime import hub

    monkeypatch.setattr(hub, "WS_CONNECTIONS_PER_USER", 1)
    _, headers = create(client)
    _, other = create(client)
    with client.websocket_connect("/api/events", headers=headers) as first:
        assert first.receive_json()["type"] == "heartbeat"
        with client.websocket_connect("/api/events", headers=headers) as extra:
            with pytest.raises(WebSocketDisconnect) as denied:
                extra.receive_json()
            assert denied.value.code == 1013
        with client.websocket_connect("/api/events", headers=other) as allowed:
            assert allowed.receive_json()["type"] == "heartbeat"
    with client.websocket_connect("/api/events", headers=headers) as reopened:
        assert reopened.receive_json()["type"] == "heartbeat"


def test_ws_handshake_limits(client, monkeypatch):
    from app.api import routes

    monkeypatch.setattr(routes, "WS_HANDSHAKES_PER_IP", 3)
    monkeypatch.setattr(routes, "WS_HANDSHAKES_PER_USER", 1)
    _, headers = create(client)
    _, other = create(client)
    with client.websocket_connect("/api/events", headers=headers) as first:
        assert first.receive_json()["type"] == "heartbeat"
    with client.websocket_connect("/api/events", headers=headers) as limited:
        with pytest.raises(WebSocketDisconnect) as denied:
            limited.receive_json()
        assert denied.value.code == 1013
    with client.websocket_connect("/api/events", headers=other) as allowed:
        assert allowed.receive_json()["type"] == "heartbeat"
    with pytest.raises(WebSocketDisconnect) as denied:
        with client.websocket_connect("/api/events", headers=other):
            pytest.fail("IP limit should reject the upgrade")
    assert denied.value.code == 1008


def test_cancel_during_ws_cleanup_releases_slot(client, monkeypatch):
    import asyncio
    from starlette.websockets import WebSocket
    from app.api.routes import events
    from app.realtime import hub as realtime

    hub = client.app.state.hub
    _, headers = create(client)
    monkeypatch.setattr(realtime, "WS_CONNECTIONS_PER_USER", 1)

    async def cancel_connection():
        attached = asyncio.Event()
        draining = asyncio.Event()
        finish = asyncio.Event()
        timer = None

        async def watch(connection):
            nonlocal timer
            timer = connection.expiry = asyncio.get_running_loop().call_later(
                60, hub.stop_typing, connection
            )
            attached.set()
            try:
                await asyncio.Future()
            finally:
                draining.set()
                await finish.wait()

        connected = False

        async def receive():
            nonlocal connected
            if not connected:
                connected = True
                return {"type": "websocket.connect"}
            await attached.wait()
            return {"type": "websocket.disconnect"}

        async def send(frame):
            assert frame["type"] == "websocket.accept"

        ws = WebSocket(
            {
                "type": "websocket",
                "app": client.app,
                "headers": [(b"origin", ORIGIN.encode()), (b"cookie", headers["cookie"].encode())],
            },
            receive,
            send,
        )
        with monkeypatch.context() as patch:
            patch.setattr(hub, "watch_activity", watch)
            owner = asyncio.create_task(events(ws))
            await asyncio.wait_for(draining.wait(), 5)
            owner.cancel()
            finish.set()
            with pytest.raises(asyncio.CancelledError):
                await asyncio.wait_for(owner, 5)
        assert timer.cancelled()

    client.portal.call(cancel_connection)
    with client.websocket_connect("/api/events", headers=headers) as reopened:
        assert reopened.receive_json()["type"] == "heartbeat"


def test_one_failed_delivery_preserves_other_tab_and_history(client, monkeypatch, caplog):
    from app.core.security import token_digest
    from app.realtime import hub

    _, sender = create(client)
    peer, good = create(client)
    path = f"/api/dialogs/{dialog(client, sender, peer)}/messages"
    login = client.post("/api/login", json={"username": peer["username"], "password": PASS})
    bad_token = login.cookies["imsit_session"]
    bad = {"cookie": f"imsit_session={bad_token}"}
    client.cookies.clear()
    with (
        client.websocket_connect("/api/events", headers=bad) as broken,
        client.websocket_connect("/api/events", headers=good) as healthy,
    ):
        for tab in (broken, healthy):
            assert tab.receive_json()["type"] == "heartbeat"
        authenticate = hub.authenticate

        async def check(db, key):
            if key == token_digest(bad_token):
                raise SQLAlchemyError("private SQL parameters")
            return await authenticate(db, key)

        monkeypatch.setattr(hub, "authenticate", check)
        response = client.post(path, headers=sender, json={"body": "delivery test body"})
        assert response.status_code == 201
        assert healthy.receive_json() == {"type": "message.created", "message": response.json()}
        with pytest.raises(WebSocketDisconnect) as closed:
            broken.receive_json()
        assert closed.value.code == 1011
        assert client.get(path, headers=good).json()["items"] == [response.json()]
    errors = [json.loads(r.message) for r in caplog.records if r.levelname == "ERROR"]
    assert {
        "event": "ws_update_failed",
        "operation": "delivery",
        "kind": "SQLAlchemyError",
    } in errors
    assert {
        "event": "message_publish_failed",
        "request_id": response.headers["x-request-id"],
        "kind": "SQLAlchemyError",
    } in errors
    for private in (bad_token, "delivery test body", "private SQL parameters"):
        assert private not in caplog.text


@pytest.mark.parametrize("operation", ["heartbeat", "presence"])
def test_activity_database_failure(client, monkeypatch, caplog, operation):
    from app.realtime import hub

    user, headers = create(client)

    async def fail(*args):
        raise SQLAlchemyError("private SQL parameters")

    with client.websocket_connect("/api/events", headers=headers) as tab:
        assert tab.receive_json()["type"] == "heartbeat"
        if operation == "heartbeat":
            monkeypatch.setattr(hub, "mark_seen", fail)
            instance = client.app.state.hub

            async def heartbeat():
                await instance.update(next(iter(instance.clients)), heartbeat=True)

            client.portal.call(heartbeat)
        else:
            monkeypatch.setattr(hub.dialogs, "contacts", fail)
            client.portal.call(client.app.state.hub.refresh_users, user["id"])
        with pytest.raises(WebSocketDisconnect) as closed:
            tab.receive_json()
        assert closed.value.code == 1011
    assert {"event": "ws_update_failed", "operation": operation, "kind": "SQLAlchemyError"} in [
        json.loads(r.message) for r in caplog.records if r.levelname == "ERROR"
    ]
    assert "private SQL parameters" not in caplog.text


@pytest.mark.parametrize("fail_rotation", [False, True])
def test_atomic_session_rotation(client, monkeypatch, fail_rotation):
    from sqlalchemy import select
    from unittest.mock import AsyncMock
    from app.core.db import Sessions
    from app.core.security import token_digest
    from app.models.entities import LoginSession
    from app.repositories import store

    user, old = create(client)
    old_digest = token_digest(old["cookie"].split("=", 1)[1])
    hub = client.app.state.hub
    revoke = AsyncMock(wraps=hub.revoke)
    monkeypatch.setattr(hub, "revoke", revoke)

    async def digests():
        async with Sessions() as db:
            return (
                await db.scalars(
                    select(LoginSession.digest).where(LoginSession.user_id == user["id"])
                )
            ).all()

    if fail_rotation:
        remove = store.remove_session

        async def fail_after_remove(db, digest):
            await remove(db, digest)
            await db.flush()
            raise SQLAlchemyError("rotation failed")

        monkeypatch.setattr(store, "remove_session", fail_after_remove)
    with client.websocket_connect("/api/events", headers=old) as tab:
        assert tab.receive_json()["type"] == "heartbeat"
        result = client.post(
            "/api/login", headers=old, json={"username": user["username"], "password": PASS}
        )
        if fail_rotation:
            assert result.status_code == 500 and "set-cookie" not in result.headers
            revoke.assert_not_awaited()
            assert client.portal.call(digests) == [old_digest]
            assert client.get("/api/me", headers=old).status_code == 200
        else:
            assert result.status_code == 200
            new = token_digest(result.cookies["imsit_session"])
            assert new != old_digest and client.portal.call(digests) == [new]
            revoke.assert_awaited_once_with(old_digest)
            with pytest.raises(WebSocketDisconnect) as closed:
                tab.receive_json()
            assert closed.value.code == 4401
            assert client.get("/api/me").json() == user
            assert client.get("/api/me", headers=old).status_code == 401


def test_message_commit_failure(client, monkeypatch):
    from unittest.mock import AsyncMock
    from sqlalchemy.ext.asyncio import AsyncSession

    _, sender = create(client)
    peer, recipient = create(client)
    path = f"/api/dialogs/{dialog(client, sender, peer)}/messages"
    publish = AsyncMock()
    monkeypatch.setattr(client.app.state.hub, "publish", publish)

    async def fail_commit(db):
        await db.flush()
        raise SQLAlchemyError("commit failed")

    monkeypatch.setattr(AsyncSession, "commit", fail_commit)
    assert client.post(path, headers=sender, json={"body": "unsaved"}).status_code == 500
    publish.assert_not_awaited()
    assert client.get(path, headers=recipient).json()["items"] == []


def photo_upload():
    from io import BytesIO
    from PIL import Image

    blob = BytesIO()
    Image.new("RGB", (960, 540), "#496b70").save(blob, "PNG")
    return {"file": ("sample.png", blob.getvalue(), "image/png")}


def test_avatar_lifecycle_and_notifications(client):
    from io import BytesIO
    from PIL import Image

    owner, auth = create(client)
    peer, reader = create(client)
    _, unknown = create(client)
    dialog(client, auth, peer)
    path = "/api/me/avatar"
    previous = None
    with client.websocket_connect("/api/events", headers=auth) as mine:
        assert mine.receive_json()["type"] == "heartbeat"
        with (
            client.websocket_connect("/api/events", headers=reader) as theirs,
            client.websocket_connect("/api/events", headers=unknown) as stranger,
        ):
            assert theirs.receive_json()["type"] == stranger.receive_json()["type"] == "heartbeat"
            assert mine.receive_json()["type"] == "activity.snapshot"
            for operation in ["create", "replace", "delete"]:
                if operation == "delete":
                    response = client.post(path + "/delete", json={}, headers=auth)
                    avatar_id = None
                    assert response.json() == owner
                else:
                    response = client.post(path, files=photo_upload(), headers=auth)
                    avatar_id = response.json()["avatar_id"]
                    assert len(avatar_id) == 32 and int(avatar_id, 16) > 0
                    assert response.json() == {**owner, "avatar_id": avatar_id}
                    url = "/api/avatars/" + avatar_id
                    assert client.get(url).status_code == 401
                    image = client.get(url, headers=reader)
                    assert image.headers["cache-control"] == "no-store"
                    assert image.headers["content-type"] == "image/webp"
                    with Image.open(BytesIO(image.content)) as photo:
                        assert photo.size == (256, 256)
                assert response.status_code == 200
                assert client.get("/api/me", headers=auth).json() == response.json()
                assert (
                    client.get("/api/dialogs", headers=reader).json()[0]["peer"].get("avatar_id")
                    == avatar_id
                )
                if previous:
                    assert client.get("/api/avatars/" + previous, headers=reader).status_code == 404
                previous = avatar_id
                for socket in (mine, theirs):
                    assert socket.receive_json() == {
                        "type": "avatar.updated",
                        "user_id": owner["id"],
                        "avatar_id": avatar_id,
                    }
            assert client.post("/api/logout", headers=unknown).status_code == 204
            with pytest.raises(WebSocketDisconnect) as exc:
                stranger.receive_json()
            assert exc.value.code == 4401


def test_avatar_validation_and_failed_commits(client, monkeypatch):
    from unittest.mock import AsyncMock
    from sqlalchemy.ext.asyncio import AsyncSession

    owner, auth = create(client)
    path = "/api/me/avatar"
    publish = AsyncMock(side_effect=OSError())
    monkeypatch.setattr(client.app.state.hub, "publish", publish)
    assert client.post(path, files=photo_upload()).status_code == 401
    assert client.post(path + "/delete", json={}).status_code == 401
    assert client.post(path + "/delete", headers=auth, json={"id": 2}).status_code == 422
    invalid = {"file": ("bad.png", b"invalid", "image/png")}
    assert client.post(path, files=invalid, headers=auth).status_code == 422
    extra = client.post(path, files=photo_upload(), data={"user_id": "2"}, headers=auth)
    assert extra.status_code == 422
    with monkeypatch.context() as patch:
        patch.setattr(AsyncSession, "commit", AsyncMock(side_effect=SQLAlchemyError()))
        assert client.post(path, files=photo_upload(), headers=auth).status_code == 500
    assert client.get("/api/me", headers=auth).json() == owner
    publish.assert_not_awaited()
    saved = client.post(path, files=photo_upload(), headers=auth)
    assert saved.status_code == 200
    publish.assert_awaited_once()
    assert client.get("/api/me", headers=auth).json() == saved.json()
    assert client.post(path + "/delete", json={}, headers=auth).json() == owner


def test_photo_receipt_commit_and_notification_failures(client, tmp_path, monkeypatch):
    from unittest.mock import AsyncMock
    from sqlalchemy.ext.asyncio import AsyncSession

    client.app.state.media_dir = tmp_path
    _, sender = create(client)
    peer, recipient = create(client)
    path = f"/api/dialogs/{dialog(client, sender, peer)}"
    photo = client.post(
        path + "/photos", headers=sender, data={"client_id": uuid4().hex}, files=photo_upload()
    ).json()
    update = {"read_id": photo["id"]}
    publish = AsyncMock(side_effect=OSError("notification unavailable"))
    monkeypatch.setattr(client.app.state.hub, "publish", publish)
    with monkeypatch.context() as patch:
        patch.setattr(AsyncSession, "commit", AsyncMock(side_effect=SQLAlchemyError()))
        failed = client.post(path + "/receipts", headers=recipient, json=update)
        assert failed.status_code == 500
    publish.assert_not_awaited()
    assert client.get("/api/dialogs", headers=sender).json()[0]["receipts"] == []

    saved = client.post(path + "/receipts", headers=recipient, json=update)
    assert saved.status_code == 200 and saved.json()["delivered_id"] == photo["id"]
    assert client.post(path + "/receipts", headers=recipient, json=update).json() == saved.json()
    publish.assert_awaited_once()
    assert client.get("/api/dialogs", headers=sender).json()[0]["receipts"] == [saved.json()]


def test_photo_delivery_privacy_and_retry(client, tmp_path):
    from io import BytesIO
    from PIL import Image
    from app.core.db import Sessions
    from app.models.entities import User

    client.app.state.media_dir = tmp_path
    a, ha = create(client)
    b, hb = create(client)
    outsider, hc = create(client)
    did = dialog(client, ha, b)
    path = f"/api/dialogs/{did}"
    fields = {"client_id": uuid4().hex, "caption": "  подпись  "}
    files = photo_upload()

    def send(headers, data):
        return client.post(path + "/photos", headers=headers, data=data, files=files)

    async def promote():
        async with Sessions() as db:
            user = await db.get(User, outsider["id"])
            user.role = "admin"
            await db.commit()

    client.portal.call(promote)
    assert send(hc, fields).status_code == 404
    assert send({}, fields).status_code == 401
    assert send({**ha, "x-imsit-request": "0"}, fields).status_code == 403
    assert send(ha, {**fields, "sender_id": 5}).status_code == 400
    assert send(ha, {**fields, "caption": "a" * 4001}).status_code == 422
    assert not list(tmp_path.iterdir())
    with client.websocket_connect("/api/events", headers=hb) as ws:
        assert ws.receive_json()["type"] == "heartbeat"
        first = send(ha, fields)
        assert first.status_code == 201
        message = first.json()
        assert message["body"] == "📷 Фотография" and message["sender_id"] == a["id"]
        assert message["client_id"] == fields["client_id"]
        assert ws.receive_json() == {"type": "message.created", "message": message}
        text = {"client_id": fields["client_id"], "body": message["body"]}
        assert client.post(path + "/messages", headers=ha, json=text).status_code == 409
        again = send(ha, fields)
        assert again.status_code == 200 and again.json() == message
        assert send(ha, {**fields, "caption": "изменена"}).status_code == 409
        assert len(list(tmp_path.iterdir())) == 2
        assert client.get(path + "/messages", headers=hb).json()["items"] == [message]
        assert client.get("/api/dialogs", headers=ha).json()[0]["last_message"] == message
        saved = send(hb, {"client_id": uuid4().hex}).json()
        assert saved["attachments"][0]["caption"] == ""
        assert ws.receive_json()["message"] == saved
    (item,) = message["attachments"]
    assert item["type"] == "photo" and item["caption"] == "подпись"
    assert not {"source_digest", "storage_key", "thumbnail_key", "original_name"} & item.keys()
    url = f"/api/attachments/{item['id']}"
    for suffix in ("", "?thumbnail=true", "?download=true"):
        assert client.get(url + suffix).status_code == 401
        assert client.get(url + suffix, headers=hc).status_code == 404
        for member in [ha, hb]:
            response = client.get(url + suffix, headers=member)
            assert response.headers["content-type"] == "image/webp"
            assert response.headers["cache-control"] == "no-store"
            with Image.open(BytesIO(response.content)) as img:
                assert img.size == ((480, 270) if "thumbnail" in suffix else (960, 540))
            if "download" in suffix:
                assert "attachment" in response.headers["content-disposition"]


def test_photo_invalid_data_and_rollback(client, tmp_path, monkeypatch):
    from unittest.mock import AsyncMock
    from sqlalchemy.ext.asyncio import AsyncSession

    client.app.state.media_dir = tmp_path
    _, ha = create(client)
    b, hb = create(client)
    path = f"/api/dialogs/{dialog(client, ha, b)}"
    fields = {"client_id": uuid4().hex}

    def send(files):
        return client.post(path + "/photos", headers=ha, data=fields, files=files)

    publish = AsyncMock()
    monkeypatch.setattr(client.app.state.hub, "publish", publish)
    assert send({"file": ("bad.jpg", b"bad", "image/jpeg")}).status_code == 422
    assert (
        send({"file": ("big.png", b"a" * (15 * 1024 * 1024 + 1), "image/png")}).status_code == 413
    )
    monkeypatch.setattr(AsyncSession, "commit", AsyncMock(side_effect=SQLAlchemyError()))
    assert send(photo_upload()).status_code == 500
    assert not list(tmp_path.iterdir())
    publish.assert_not_awaited()
    assert client.get(path + "/messages", headers=hb).json()["items"] == []


def test_download_only_file_privacy_and_deduplication(client, tmp_path):
    client.app.state.media_dir = tmp_path
    assert client.get("/api/health").json()["uploads"] == ["photo", "file"]
    _, ha = create(client)
    b, hb = create(client)
    _, outsider = create(client)
    path = f"/api/dialogs/{dialog(client, ha, b)}"
    fields = {"client_id": uuid4().hex, "caption": "  документ  "}
    data = b"<html>file</html>"

    def send(headers, name="example.html", payload=data):
        files = {"file": (name, payload, "text/html")}
        return client.post(path + "/files", headers=headers, data=fields, files=files)

    assert send(outsider).status_code == 404
    assert send(ha, payload=b"").status_code == 422
    assert send(ha, payload=b"x" * (15 * 1024 * 1024 + 1)).status_code == 413
    with client.websocket_connect("/api/events", headers=hb) as ws:
        assert ws.receive_json()["type"] == "heartbeat"
        first = send(ha)
        assert first.status_code == 201
        message = first.json()
        assert ws.receive_json()["message"] == message
        assert not message["attachments"]
        assert message["body"] == "📎 example.html"
        assert message["client_id"] == fields["client_id"]
        text = {"client_id": fields["client_id"], "body": message["body"]}
        assert client.post(path + "/messages", headers=ha, json=text).status_code == 409
        (item,) = message["files"]
        assert item["original_name"] == "example.html" and item["caption"] == "документ"
        assert not {"source_digest", "storage_key", "thumbnail_key"} & item.keys()
        again = send(ha)
        assert again.status_code == 200 and again.json() == message
        assert send(ha, name="other.html").status_code == 409
        assert send(ha, payload=b"changed").status_code == 409
        assert len(list(tmp_path.iterdir())) == 1
        assert client.get(path + "/messages", headers=hb).json()["items"] == [message]
    url = f"/api/attachments/{item['id']}"
    assert client.get(url).status_code == 401
    assert client.get(url, headers=outsider).status_code == 404
    assert client.get(url + "?thumbnail=true", headers=ha).status_code == 404
    for suffix in ("", "?download=true"):
        response = client.get(url + suffix, headers=hb)
        assert response.content == data
        assert response.headers["content-type"] == "application/octet-stream"
        assert response.headers["x-content-type-options"] == "nosniff"
        assert response.headers["cache-control"] == "no-store"
        assert response.headers["content-disposition"].startswith("attachment;")
