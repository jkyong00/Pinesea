import hashlib
import json
import os
import random
import sqlite3
import string
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from flask import Flask, jsonify, request

app = Flask(__name__)

# ---- 알리고(Aligo) 자동 문자 연동 (외부 웹호스팅 환경변수 설정 시 자동 발송) ----
ALIGO_API_KEY = os.environ.get("ALIGO_API_KEY", "").strip()
ALIGO_USER_ID = os.environ.get("ALIGO_USER_ID", "").strip()
ALIGO_SENDER = os.environ.get("ALIGO_SENDER", "").strip()  # 알리고 사전 등록 발신번호
OWNER_PHONE = os.environ.get("OWNER_PHONE", "01057881967").strip().replace("-", "")


def send_sms_aligo(receiver: str, msg: str, title: str = "서산 파인씨펜션") -> dict:
    """외부 호스팅 환경변수(ALIGO_*)가 설정되어 있을 때만 알리고 SMS/LMS를 자동 발송합니다."""
    if not (ALIGO_API_KEY and ALIGO_USER_ID and ALIGO_SENDER):
        return {"sent": False, "reason": "not_configured"}
    clean_receiver = (receiver or "").strip().replace("-", "").replace(" ", "")
    if len(clean_receiver) < 9:
        return {"sent": False, "reason": "invalid_phone"}
    payload = {
        "key": ALIGO_API_KEY,
        "user_id": ALIGO_USER_ID,
        "sender": ALIGO_SENDER.replace("-", ""),
        "receiver": clean_receiver,
        "msg": msg,
        "title": title,
    }
    try:
        data = urllib.parse.urlencode(payload).encode("utf-8")
        req = urllib.request.Request("https://apis.aligo.in/send/", data=data, method="POST")
        with urllib.request.urlopen(req, timeout=8) as resp:
            res = json.loads(resp.read().decode("utf-8", errors="replace"))
            ok = str(res.get("result_code")) == "1"
            return {"sent": ok, "reason": res.get("message", "")}
    except Exception as exc:
        return {"sent": False, "reason": str(exc)[:120]}

DATA_DIR = os.environ.get("DATA_DIR", ".")
os.makedirs(DATA_DIR, exist_ok=True)
DB_PATH = os.path.join(DATA_DIR, "pinesea.db")

ROOMS = [
    {"id": "vip1", "name": "VIP 1동", "tag": "15평 · 기준 2/최대 4명 (초과 1인 1만)", "base_price": 0, "base_guests": 2, "extra_guest_fee": 10000},
    {"id": "vip2", "name": "VIP 2동", "tag": "15평 · 기준 2/최대 4명 (초과 1인 1만)", "base_price": 0, "base_guests": 2, "extra_guest_fee": 10000},
    {"id": "vip3", "name": "VIP 3동", "tag": "15평 · 기준 2/최대 4명 (초과 1인 1만)", "base_price": 0, "base_guests": 2, "extra_guest_fee": 10000},
    {"id": "vip12", "name": "VIP 1+2동", "tag": "가족·단체 2동 · 기준 4명 (초과 1인 1만)", "base_price": 0, "base_guests": 4, "extra_guest_fee": 10000},
    {"id": "bada1", "name": "바다 1동", "tag": "17평 · 기준 4/최대 6명 (초과 1인 1만)", "base_price": 0, "base_guests": 4, "extra_guest_fee": 10000},
    {"id": "bada2", "name": "바다 2동", "tag": "50평 · 기준 10/최대 15명 (초과 1인 1만)", "base_price": 0, "base_guests": 10, "extra_guest_fee": 10000},
    {"id": "bada3", "name": "바다 3동", "tag": "26평 · 기준 6/최대 8명 (초과 1인 1만)", "base_price": 0, "base_guests": 6, "extra_guest_fee": 10000},
    {"id": "bada5", "name": "바다 5동", "tag": "26평 · 기준 6/최대 8명 (초과 1인 1만)", "base_price": 0, "base_guests": 6, "extra_guest_fee": 10000},
    {"id": "bada6", "name": "바다 6동", "tag": "17평 · 기준 4/최대 6명 (초과 1인 1만)", "base_price": 0, "base_guests": 4, "extra_guest_fee": 10000},
    {"id": "pungcha", "name": "풍차동", "tag": "35평 · 기준 8/최대 12명 (초과 1인 1만)", "base_price": 0, "base_guests": 8, "extra_guest_fee": 10000},
]

ROOM_MAP = {r["id"]: r for r in ROOMS}

# 기본요금 (비수기): (일~목, 금, 토/공휴일전일)
DEFAULT_PRICES = {
    "vip1":    (80000, 100000, 140000),
    "vip2":    (80000, 100000, 140000),
    "vip3":    (80000, 100000, 140000),
    "vip12":   (150000, 250000, 250000),  # 가족동: 평일 15만, 주말 25만
    "pungcha": (200000, 300000, 350000),
    "bada1":   (120000, 150000, 180000),
    "bada2":   (300000, 400000, 450000),
    "bada3":   (150000, 220000, 260000),
    "bada5":   (150000, 220000, 260000),
    "bada6":   (120000, 150000, 180000),
}

# 성수기요금 (7월 20일 ~ 8월 15일): (일~목, 금, 토/공휴일전일)
PEAK_PRICES = {
    "vip1":    (100000, 140000, 160000),
    "vip2":    (100000, 140000, 160000),
    "vip3":    (100000, 140000, 160000),
    "vip12":   (150000, 250000, 250000),  # 성수기 별도 문의 가능 (기본값 유지)
    "pungcha": (300000, 350000, 400000),
    "bada1":   (150000, 180000, 200000),
    "bada2":   (400000, 450000, 500000),
    "bada3":   (220000, 260000, 300000),
    "bada5":   (220000, 260000, 300000),
    "bada6":   (150000, 180000, 200000),
}

# 이전 기본요금 (기존 DB 자동 갱신용)
PREV_DEFAULT_PRICES = {
    "vip1":    (90000, 160000),
    "vip2":    (90000, 160000),
    "vip3":    (90000, 160000),
    "pungcha": (220000, 385000),
    "bada1":   (135000, 200000),
    "bada2":   (330000, 500000),
    "bada3":   (170000, 280000),
    "bada5":   (170000, 280000),
    "bada6":   (135000, 200000),
}

CONFLICTS = {
    "vip1": {"vip1", "vip12"},
    "vip2": {"vip2", "vip12"},
    "vip12": {"vip12", "vip1", "vip2"},
}


def hash_pw(pw: str) -> str:
    return hashlib.sha256(f"pinesea:{pw}".encode("utf-8")).hexdigest()


def get_db():
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    return conn


def init_db():
    with get_db() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS bookings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                code TEXT UNIQUE NOT NULL,
                room_id TEXT NOT NULL,
                checkin TEXT NOT NULL,
                checkout TEXT NOT NULL,
                nights INTEGER NOT NULL,
                guests INTEGER NOT NULL,
                pets INTEGER NOT NULL DEFAULT 0,
                bbq_type TEXT NOT NULL DEFAULT 'none',
                extra_fee INTEGER NOT NULL DEFAULT 0,
                guest_name TEXT NOT NULL,
                guest_phone TEXT NOT NULL,
                memo TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT '입금대기',
                created_at TEXT NOT NULL
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS room_prices (
                room_id TEXT PRIMARY KEY,
                weekday_price INTEGER NOT NULL DEFAULT 0,
                weekend_price INTEGER NOT NULL DEFAULT 0
            )
        """)
        defaults = {
            "bank_name": "입금 계좌 설정 필요",
            "bank_account": "관리자에서 계좌번호 입력",
            "bank_holder": "서산 파인씨펜션",
            "admin_pw_hash": hash_pw("1234"),
            "notice": "예약 접수 후 전화(010-5788-1967) 또는 입금 확인 시 최종 확정됩니다.",
        }
        for k, v in defaults.items():
            conn.execute("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", (k, v))
        for r in ROOMS:
            rid = r["id"]
            dwk, dfri, dsat = DEFAULT_PRICES.get(rid, (0, 0, 0))
            conn.execute(
                "INSERT OR IGNORE INTO room_prices (room_id, weekday_price, weekend_price) VALUES (?, ?, ?)",
                (rid, dwk, dsat),
            )
            # Upgrade unconfigured (0, 0) or previous default rows to updated official prices
            conn.execute(
                "UPDATE room_prices SET weekday_price = ?, weekend_price = ? WHERE room_id = ? AND weekday_price = 0 AND weekend_price = 0",
                (dwk, dsat, rid),
            )
            prev = PREV_DEFAULT_PRICES.get(rid)
            if prev:
                conn.execute(
                    "UPDATE room_prices SET weekday_price = ?, weekend_price = ? WHERE room_id = ? AND weekday_price = ? AND weekend_price = ?",
                    (dwk, dsat, rid, prev[0], prev[1]),
                )
        conn.commit()


def get_settings(conn):
    rows = conn.execute("SELECT key, value FROM settings").fetchall()
    return {r["key"]: r["value"] for r in rows}


def get_rooms_with_prices(conn):
    prows = conn.execute("SELECT room_id, weekday_price, weekend_price FROM room_prices").fetchall()
    pmap = {p["room_id"]: (p["weekday_price"], p["weekend_price"]) for p in prows}
    out = []
    for r in ROOMS:
        wk, we = pmap.get(r["id"], (0, 0))
        out.append({
            "id": r["id"],
            "name": r["name"],
            "tag": r["tag"],
            "weekday_price": wk,
            "weekend_price": we,
            "base_guests": r.get("base_guests", 0),
            "extra_guest_fee": r.get("extra_guest_fee", 0),
        })
    return out


def conflict_set(room_id: str):
    return CONFLICTS.get(room_id, {room_id})


def is_peak_date(d) -> bool:
    md = (d.month, d.day)
    return (7, 20) <= md <= (8, 15)


def calc_room_total(conn, room_id: str, checkin: str, checkout: str):
    row = conn.execute(
        "SELECT weekday_price, weekend_price FROM room_prices WHERE room_id = ?",
        (room_id,),
    ).fetchone()
    dwk, dfri, dsat = DEFAULT_PRICES.get(room_id, (0, 0, 0))
    pwk, pfri, psat = PEAK_PRICES.get(room_id, (0, 0, 0))
    use_custom = False
    if row and (row["weekday_price"] != dwk or row["weekend_price"] != dsat) and (row["weekday_price"] > 0 or row["weekend_price"] > 0):
        use_custom = True
    cur = datetime.strptime(checkin, "%Y-%m-%d").date()
    end = datetime.strptime(checkout, "%Y-%m-%d").date()
    total = 0
    while cur < end:
        wd = cur.weekday()  # Mon=0 .. Fri=4, Sat=5, Sun=6
        if use_custom:
            wk_val = row["weekday_price"]
            we_val = row["weekend_price"] if row["weekend_price"] > 0 else wk_val
            total += we_val if wd in (4, 5) else wk_val
        else:
            if is_peak_date(cur):
                day_wk, day_fri, day_sat = pwk, pfri, psat
            else:
                day_wk, day_fri, day_sat = dwk, dfri, dsat
            if wd == 4:
                total += day_fri
            elif wd == 5:
                total += day_sat
            else:
                total += day_wk
        cur += timedelta(days=1)
    return total


def is_room_available(conn, room_id: str, checkin: str, checkout: str) -> bool:
    targets = conflict_set(room_id)
    placeholders = ",".join("?" for _ in targets)
    row = conn.execute(
        f"""
        SELECT 1 FROM bookings
        WHERE room_id IN ({placeholders})
          AND status IN ('입금대기', '예약확정')
          AND checkin < ? AND checkout > ?
        LIMIT 1
        """,
        (*targets, checkout, checkin),
    ).fetchone()
    return row is None


def check_admin(conn, pw: str) -> bool:
    settings = get_settings(conn)
    return hash_pw(pw or "") == settings.get("admin_pw_hash")


@app.get("/api/load")
def load():
    init_db()
    with get_db() as conn:
        settings = get_settings(conn)
        rooms = get_rooms_with_prices(conn)
        booked = conn.execute(
            """
            SELECT room_id, checkin, checkout, status
            FROM bookings
            WHERE status IN ('입금대기', '예약확정')
            ORDER BY checkin ASC
            """
        ).fetchall()
        public_booked = [dict(b) for b in booked]
    return jsonify(
        rooms=rooms,
        bank={
            "name": settings.get("bank_name", ""),
            "account": settings.get("bank_account", ""),
            "holder": settings.get("bank_holder", ""),
        },
        notice=settings.get("notice", ""),
        booked=public_booked,
    )


@app.get("/api/availability")
def availability():
    init_db()
    checkin = (request.args.get("checkin") or "").strip()
    checkout = (request.args.get("checkout") or "").strip()
    try:
        ci = datetime.strptime(checkin, "%Y-%m-%d").date()
        co = datetime.strptime(checkout, "%Y-%m-%d").date()
        if co <= ci:
            return jsonify(ok=False, error="퇴실일은 입실일 이후여야 합니다."), 400
    except ValueError:
        return jsonify(ok=False, error="날짜 형식이 올바르지 않습니다."), 400

    with get_db() as conn:
        rooms = get_rooms_with_prices(conn)
        for r in rooms:
            r["available"] = is_room_available(conn, r["id"], checkin, checkout)
            r["room_total"] = calc_room_total(conn, r["id"], checkin, checkout)
    return jsonify(ok=True, rooms=rooms, nights=(co - ci).days)


@app.post("/api/book")
def book():
    init_db()
    data = request.get_json(silent=True) or {}
    room_id = (data.get("room_id") or "").strip()
    checkin = (data.get("checkin") or "").strip()
    checkout = (data.get("checkout") or "").strip()
    guest_name = (data.get("guest_name") or "").strip()
    guest_phone = (data.get("guest_phone") or "").strip()
    memo = (data.get("memo") or "").strip()[:300]
    bbq_type = (data.get("bbq_type") or "none").strip()

    try:
        guests = max(1, min(30, int(data.get("guests") or 2)))
        pets = max(0, min(10, int(data.get("pets") or 0)))
    except (TypeError, ValueError):
        return jsonify(ok=False, error="인원·반려견 수를 확인해 주세요."), 400

    if room_id not in ROOM_MAP:
        return jsonify(ok=False, error="객실을 선택해 주세요."), 400
    if not guest_name or len(guest_phone.replace("-", "")) < 8:
        return jsonify(ok=False, error="예약자 성함과 연락처를 정확히 입력해 주세요."), 400

    try:
        ci = datetime.strptime(checkin, "%Y-%m-%d").date()
        co = datetime.strptime(checkout, "%Y-%m-%d").date()
        nights = (co - ci).days
        if nights < 1 or nights > 30:
            return jsonify(ok=False, error="숙박 기간을 확인해 주세요 (1~30박)."), 400
    except ValueError:
        return jsonify(ok=False, error="날짜 형식이 올바르지 않습니다."), 400

    room_info = ROOM_MAP[room_id]
    base_guests = room_info.get("base_guests", 0)
    per_guest_fee = room_info.get("extra_guest_fee", 0)
    extra_guest_count = max(0, guests - base_guests) if base_guests > 0 else 0
    extra_guest_total = extra_guest_count * per_guest_fee * nights

    bbq_fee = 20000 if bbq_type == "small" else (30000 if bbq_type == "large" else 0)
    pet_fee = pets * 10000
    extra_fee = bbq_fee + pet_fee + extra_guest_total

    with get_db() as conn:
        if not is_room_available(conn, room_id, checkin, checkout):
            return jsonify(ok=False, error="선택하신 날짜에 해당 객실이 이미 예약되어 있습니다."), 409

        suffix = "".join(random.choices(string.digits, k=4))
        code = f"PS-{ci.strftime('%m%d')}-{suffix}"
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        conn.execute(
            """
            INSERT INTO bookings
            (code, room_id, checkin, checkout, nights, guests, pets, bbq_type, extra_fee, guest_name, guest_phone, memo, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '입금대기', ?)
            """,
            (code, room_id, checkin, checkout, nights, guests, pets, bbq_type, extra_fee, guest_name, guest_phone, memo, now),
        )
        conn.commit()
        room_total = calc_room_total(conn, room_id, checkin, checkout)
        settings = get_settings(conn)

    # 자동 문자 발송 (외부 호스팅 ALIGO_* 설정 시 동작)
    rname = ROOM_MAP[room_id]["name"]
    total_est = room_total + extra_fee
    bank_line = f"{settings.get('bank_name', '')} {settings.get('bank_account', '')} ({settings.get('bank_holder', '')})".strip()
    owner_msg = (
        f"[파인씨펜션 새 예약]\n"
        f"번호: {code}\n"
        f"객실: {rname}\n"
        f"일정: {checkin}~{checkout} ({nights}박)\n"
        f"인원: {guests}명 / 반려견: {pets}마리\n"
        f"예약자: {guest_name} ({guest_phone})\n"
        f"합계(예상): {total_est:,}원"
    )
    if memo:
        owner_msg += f"\n비고: {memo}"
    guest_msg = (
        f"[서산 파인씨펜션] 예약 신청이 접수되었습니다.\n"
        f"예약번호: {code}\n"
        f"객실: {rname}\n"
        f"일정: {checkin}~{checkout} ({nights}박)\n"
        f"예상금액: {total_est:,}원\n"
        f"입금계좌: {bank_line}\n"
        f"입금 확인 후 예약 확정 문자를 보내드립니다.\n"
        f"문의: 010-5788-1967"
    )
    sms_owner = send_sms_aligo(OWNER_PHONE, owner_msg, "파인씨펜션 새 예약")
    sms_guest = send_sms_aligo(guest_phone, guest_msg, "서산 파인씨펜션 예약 접수")

    return jsonify(
        ok=True,
        sms={"owner": sms_owner, "guest": sms_guest},
        booking={
            "code": code,
            "room_name": ROOM_MAP[room_id]["name"],
            "checkin": checkin,
            "checkout": checkout,
            "nights": nights,
            "guests": guests,
            "pets": pets,
            "bbq_type": bbq_type,
            "extra_fee": extra_fee,
            "room_total": room_total,
            "total_estimate": room_total + extra_fee,
            "guest_name": guest_name,
            "status": "입금대기",
        },
        bank={
            "name": settings.get("bank_name", ""),
            "account": settings.get("bank_account", ""),
            "holder": settings.get("bank_holder", ""),
        },
    )


@app.post("/api/lookup")
def lookup():
    init_db()
    data = request.get_json(silent=True) or {}
    code = (data.get("code") or "").strip().upper()
    last4 = (data.get("last4") or "").strip()
    if not code or len(last4) != 4:
        return jsonify(ok=False, error="예약번호와 연락처 뒷 4자리를 입력해 주세요."), 400
    with get_db() as conn:
        row = conn.execute("SELECT * FROM bookings WHERE UPPER(code) = ?", (code,)).fetchone()
        if not row or not row["guest_phone"].replace("-", "").endswith(last4):
            return jsonify(ok=False, error="일치하는 예약 내역이 없습니다."), 404
        room_total = calc_room_total(conn, row["room_id"], row["checkin"], row["checkout"])
    return jsonify(
        ok=True,
        booking={
            "code": row["code"],
            "room_name": ROOM_MAP.get(row["room_id"], {}).get("name", row["room_id"]),
            "checkin": row["checkin"],
            "checkout": row["checkout"],
            "nights": row["nights"],
            "guests": row["guests"],
            "pets": row["pets"],
            "bbq_type": row["bbq_type"],
            "extra_fee": row["extra_fee"],
            "room_total": room_total,
            "guest_name": row["guest_name"],
            "status": row["status"],
            "memo": row["memo"],
            "created_at": row["created_at"],
        },
    )


@app.post("/api/admin/list")
def admin_list():
    init_db()
    data = request.get_json(silent=True) or {}
    pw = data.get("password") or ""
    with get_db() as conn:
        if not check_admin(conn, pw):
            return jsonify(ok=False, error="관리자 비밀번호가 올바르지 않습니다."), 403
        rows = conn.execute("SELECT * FROM bookings ORDER BY created_at DESC LIMIT 200").fetchall()
        settings = get_settings(conn)
        rooms = get_rooms_with_prices(conn)
    bookings = []
    for row in rows:
        d = dict(row)
        d["room_name"] = ROOM_MAP.get(row["room_id"], {}).get("name", row["room_id"])
        bookings.append(d)
    return jsonify(
        ok=True,
        bookings=bookings,
        rooms=rooms,
        settings={
            "bank_name": settings.get("bank_name", ""),
            "bank_account": settings.get("bank_account", ""),
            "bank_holder": settings.get("bank_holder", ""),
            "notice": settings.get("notice", ""),
        },
    )


@app.post("/api/admin/status")
def admin_status():
    init_db()
    data = request.get_json(silent=True) or {}
    pw = data.get("password") or ""
    code = (data.get("code") or "").strip()
    new_status = (data.get("status") or "").strip()
    if new_status not in ("입금대기", "예약확정", "취소"):
        return jsonify(ok=False, error="올바르지 않은 상태입니다."), 400
    with get_db() as conn:
        if not check_admin(conn, pw):
            return jsonify(ok=False, error="관리자 비밀번호가 올바르지 않습니다."), 403
        row = conn.execute("SELECT * FROM bookings WHERE code = ?", (code,)).fetchone()
        conn.execute("UPDATE bookings SET status = ? WHERE code = ?", (new_status, code))
        conn.commit()

    sms_result = {"sent": False, "reason": "skipped"}
    if row and new_status in ("예약확정", "취소"):
        rname = ROOM_MAP.get(row["room_id"], {}).get("name", row["room_id"])
        if new_status == "예약확정":
            msg = (
                f"[서산 파인씨펜션] 예약이 확정되었습니다!\n"
                f"예약번호: {row['code']}\n"
                f"객실: {rname}\n"
                f"일정: {row['checkin']}~{row['checkout']} ({row['nights']}박)\n"
                f"입실: 오후 3시 (조기입실 시간당 1만원)\n"
                f"주소: 충남 서산시 팔봉면 호리영살길 122\n"
                f"문의: 010-5788-1967"
            )
            sms_result = send_sms_aligo(row["guest_phone"], msg, "서산 파인씨펜션 예약확정")
        else:
            msg = (
                f"[서산 파인씨펜션] 예약이 취소되었습니다.\n"
                f"예약번호: {row['code']}\n"
                f"객실: {rname} ({row['checkin']}~{row['checkout']})\n"
                f"문의: 010-5788-1967"
            )
            sms_result = send_sms_aligo(row["guest_phone"], msg, "서산 파인씨펜션 예약취소")

    return jsonify(ok=True, sms=sms_result)


@app.post("/api/admin/settings")
def admin_settings():
    init_db()
    data = request.get_json(silent=True) or {}
    pw = data.get("password") or ""
    with get_db() as conn:
        if not check_admin(conn, pw):
            return jsonify(ok=False, error="관리자 비밀번호가 올바르지 않습니다."), 403
        for k in ("bank_name", "bank_account", "bank_holder", "notice"):
            if k in data:
                conn.execute(
                    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                    (k, str(data[k]).strip()[:200]),
                )
        new_pw = (data.get("new_password") or "").strip()
        if new_pw:
            if len(new_pw) < 4:
                return jsonify(ok=False, error="새 비밀번호는 4자리 이상이어야 합니다."), 400
            conn.execute(
                "INSERT INTO settings (key, value) VALUES ('admin_pw_hash', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (hash_pw(new_pw),),
            )
        prices = data.get("prices") or []
        for p in prices:
            rid = p.get("room_id")
            if rid in ROOM_MAP:
                wk = max(0, int(p.get("weekday_price") or 0))
                we = max(0, int(p.get("weekend_price") or 0))
                conn.execute(
                    "INSERT INTO room_prices (room_id, weekday_price, weekend_price) VALUES (?, ?, ?) ON CONFLICT(room_id) DO UPDATE SET weekday_price=excluded.weekday_price, weekend_price=excluded.weekend_price",
                    (rid, wk, we),
                )
        conn.commit()
    return jsonify(ok=True)
