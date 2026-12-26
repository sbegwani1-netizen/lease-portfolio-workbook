"""Runs the lease engine's server code inside the browser. There is one user, so this file
creates the company, signs requests in and records approvals as a self-approval."""
import hashlib, io, json, os, re, secrets, zipfile
from datetime import timedelta
import anyio.to_thread


async def _inline(func, *args, **kwargs):  # the browser has no threads
    return func(*args)
anyio.to_thread.run_sync = _inline
# Python in the browser lacks scrypt. The engine's own passwords are never used here:
# sign-in is handled by the Note Zero account.
hashlib.scrypt = lambda pw, salt, n, r, p: hashlib.sha256(salt + pw).digest()

os.environ.update(NZ_DATABASE_URL="sqlite:////data/notezero.db", NZ_FILES="/data/files", NZ_WEB="/none")
TOKENS = {}


def start(email, state=None):
    os.makedirs("/data/files", exist_ok=True)
    if state is not None:
        zipfile.ZipFile(io.BytesIO(bytes(state.to_py()))).extractall("/data")
    global app, engine
    from app.main import app
    from app.db import engine, Base, Session
    from app import security, models as m
    from app.api_core import new_company
    security.CAN["admin"].add("CFO")
    Base.metadata.create_all(engine)
    security.install_triggers()
    db = Session()
    users = db.query(m.User).order_by(m.User.id).all()
    if not users:
        name = email.split("@")[0]
        users = [m.User(email=email, name=name, pw="-"), m.User(email="self-approval@local", name=name + " (self-approval)", pw="-")]
        db.add_all(users); db.flush()
        company = new_company(db, "My Company", None)
        db.add(m.Entity(company_id=company.id, code="E01", name="My Company"))
        db.add_all([m.Membership(user_id=u.id, company_id=company.id, role="CFO") for u in users])
    db.query(m.LoginSession).delete()
    company_id = db.query(m.Membership).filter_by(user_id=users[0].id).first().company_id
    for who, user in zip(("maker", "checker"), users):
        token, csrf = secrets.token_hex(24), secrets.token_hex(16)
        db.add(m.LoginSession(token_hash=security.th(token), user_id=user.id, company_id=company_id, csrf=csrf,
                              expires_at=m.now() + timedelta(days=3650)))
        TOKENS[who] = (token, csrf)
    db.commit(); db.close()


async def handle(method, path, query, content_type, body):
    body = bytes(body.to_py()) if body is not None else b""
    second = method == "POST" and (path.endswith("/rollback") or
             (re.fullmatch(r"/api/approvals/\d+", path) and json.loads(body or b"{}").get("action") != "WITHDRAW"))
    token, csrf = TOKENS["checker" if second else "maker"]
    headers = [(b"cookie", f"nz_session={token}".encode()), (b"x-csrf-token", csrf.encode()), (b"content-length", str(len(body)).encode())]
    if content_type:
        headers.append((b"content-type", content_type.encode()))
    scope = dict(type="http", asgi={"version": "3.0"}, http_version="1.1", method=method, scheme="https", path=path,
                 raw_path=path.encode(), query_string=query.encode(), headers=headers, client=("127.0.0.1", 0), server=("browser", 443), root_path="")
    sent, out = [False], dict(status=500, headers={}, body=bytearray())

    async def receive():
        if sent[0]:
            return {"type": "http.disconnect"}
        sent[0] = True
        return {"type": "http.request", "body": body, "more_body": False}

    async def send(msg):
        if msg["type"] == "http.response.start":
            out["status"] = msg["status"]
            out["headers"] = {k.decode(): v.decode("latin-1") for k, v in msg["headers"]}
        else:
            out["body"] += msg.get("body", b"")
    await app(scope, receive, send)
    # The screens offer Approve only on someone else's work, and here there is one person. Approving is recorded
    # under the second identity above, so the button is offered on your own items too.
    if method == "GET" and path == "/api/approvals" and out["status"] == 200:
        out["body"] = json.dumps([dict(a, own=False) for a in json.loads(bytes(out["body"]))]).encode()
        out["headers"]["content-length"] = str(len(out["body"]))
    return out["status"], json.dumps(out["headers"]), bytes(out["body"])


def snapshot():
    with engine.connect() as c:
        c.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE)")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for root, _, files in os.walk("/data"):
            for f in files:
                if not f.endswith(("-wal", "-shm")):
                    z.write(os.path.join(root, f), os.path.relpath(os.path.join(root, f), "/data"))
    return buf.getvalue()
