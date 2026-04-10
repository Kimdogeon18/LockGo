from flask import Flask, render_template, jsonify, request
import requests
from datetime import datetime, timedelta, timezone

app = Flask(__name__)

# ----------------------------------------
# 공공데이터포털 디코딩 서비스키
# ----------------------------------------
SERVICE_KEY = "공공데아터API키"

# ----------------------------------------
# 공영 물품보관함 API
# ----------------------------------------
BASE_URL = "https://apis.data.go.kr/B551982/psl_v2"
LOCKER_INFO_URL = f"{BASE_URL}/locker_info_v2"
LOCKER_REALTIME_URL = f"{BASE_URL}/locker_realtime_use_v2"

# ----------------------------------------
# 시간대
# ----------------------------------------
KST = timezone(timedelta(hours=9))

# ----------------------------------------
# 상태 저장소
# locker_id 기준 시연용 메모리 저장
# ----------------------------------------
reservations = {}
active_usages = {}
payments = []

# 요금 정책
BASE_MINUTES = 120        # 기본 2시간
BASE_PRICE = 3000         # 기본요금 3000원
EXTRA_UNIT_MINUTES = 30   # 추가 30분
EXTRA_UNIT_PRICE = 500    # 추가 30분당 500원


def now_kst():
    return datetime.now(KST)


def to_iso(dt):
    return dt.isoformat()


def from_iso(value):
    return datetime.fromisoformat(value)


def safe_int(value, default=0):
    try:
        if value is None or value == "":
            return default
        return int(float(value))
    except (ValueError, TypeError):
        return default


def safe_float(value, default=0.0):
    try:
        if value is None or value == "":
            return default
        return float(value)
    except (ValueError, TypeError):
        return default


def api_get(url):
    params = {
        "serviceKey": SERVICE_KEY,
        "pageNo": 1,
        "numOfRows": 1000,
        "_type": "json"
    }

    response = requests.get(url, params=params, timeout=15)
    response.raise_for_status()
    data = response.json()

    items = []

    if isinstance(data, dict):
        if "response" in data:
            body = data.get("response", {}).get("body", {})
            if isinstance(body, dict):
                if "items" in body:
                    items = body.get("items", [])
                    if isinstance(items, dict) and "item" in items:
                        items = items["item"]
                elif "item" in body:
                    items = body.get("item", [])
        elif "body" in data:
            body = data.get("body", {})
            if isinstance(body, list):
                items = body
            elif isinstance(body, dict):
                if "items" in body:
                    items = body.get("items", [])
                    if isinstance(items, dict) and "item" in items:
                        items = items["item"]
                elif "item" in body:
                    items = body.get("item", [])
                else:
                    items = [body]

    if items is None:
        items = []

    if isinstance(items, dict):
        items = [items]

    return items


def calculate_price(minutes):
    minutes = safe_int(minutes, BASE_MINUTES)

    if minutes <= BASE_MINUTES:
        return BASE_PRICE

    extra_minutes = minutes - BASE_MINUTES
    extra_units = (extra_minutes + EXTRA_UNIT_MINUTES - 1) // EXTRA_UNIT_MINUTES
    return BASE_PRICE + (extra_units * EXTRA_UNIT_PRICE)


def cleanup_expired_states():
    current = now_kst()

    expired_reservations = []
    for locker_id, reservation in reservations.items():
        expires_at = from_iso(reservation["expires_at"])
        if current >= expires_at:
            expired_reservations.append(locker_id)

    for locker_id in expired_reservations:
        del reservations[locker_id]

    expired_usages = []
    for locker_id, usage in active_usages.items():
        ends_at = from_iso(usage["ends_at"])
        if current >= ends_at:
            expired_usages.append(locker_id)

    for locker_id in expired_usages:
        del active_usages[locker_id]


def calculate_congestion(total_count, available_total):
    if total_count <= 0:
        return {"rate": 100.0, "label": "정보없음", "color": "gray"}

    used_rate = ((total_count - available_total) / total_count) * 100
    used_rate = round(used_rate, 1)

    if used_rate >= 90:
        return {"rate": used_rate, "label": "매우 혼잡", "color": "red"}
    elif used_rate >= 70:
        return {"rate": used_rate, "label": "혼잡", "color": "red"}
    elif used_rate >= 40:
        return {"rate": used_rate, "label": "보통", "color": "orange"}
    else:
        return {"rate": used_rate, "label": "여유", "color": "green"}


def calculate_next_end_info(total_count, available_total):
    if available_total > 0:
        return {
            "minutes": 0,
            "type": "available",
            "text": "즉시 사용 가능"
        }

    if total_count <= 0:
        return {
            "minutes": -1,
            "type": "unknown",
            "text": "정보 없음"
        }

    used_rate = ((total_count - available_total) / total_count) * 100

    if used_rate >= 90:
        predicted = 18
    elif used_rate >= 70:
        predicted = 12
    elif used_rate >= 40:
        predicted = 7
    else:
        predicted = 3

    return {
        "minutes": predicted,
        "type": "predicted",
        "text": f"약 {predicted}분 후 회전 예상"
    }


def get_reservation_status(locker_id):
    reservation = reservations.get(locker_id)
    if not reservation:
        return None

    current = now_kst()
    expires_at = from_iso(reservation["expires_at"])
    remaining_seconds = int((expires_at - current).total_seconds())

    if remaining_seconds <= 0:
        del reservations[locker_id]
        return None

    return {
        **reservation,
        "remaining_seconds": remaining_seconds,
        "remaining_display": f"{remaining_seconds // 60}분 {remaining_seconds % 60}초"
    }


def get_usage_status(locker_id):
    usage = active_usages.get(locker_id)
    if not usage:
        return None

    current = now_kst()
    ends_at = from_iso(usage["ends_at"])
    remaining_seconds = int((ends_at - current).total_seconds())

    if remaining_seconds <= 0:
        del active_usages[locker_id]
        return None

    return {
        **usage,
        "remaining_seconds": remaining_seconds,
        "remaining_display": f"{remaining_seconds // 60}분 {remaining_seconds % 60}초"
    }


def apply_state_overlay(locker):
    reservation = get_reservation_status(locker["id"])
    usage = get_usage_status(locker["id"])

    if reservation:
        size = reservation["size"]
        if size == "small":
            locker["small_available"] = max(0, locker["small_available"] - 1)
        elif size == "medium":
            locker["medium_available"] = max(0, locker["medium_available"] - 1)
        elif size == "large":
            locker["large_available"] = max(0, locker["large_available"] - 1)

    if usage:
        size = usage["size"]
        if size == "small":
            locker["small_available"] = max(0, locker["small_available"] - 1)
        elif size == "medium":
            locker["medium_available"] = max(0, locker["medium_available"] - 1)
        elif size == "large":
            locker["large_available"] = max(0, locker["large_available"] - 1)

    locker["available_total"] = (
        locker["small_available"] +
        locker["medium_available"] +
        locker["large_available"]
    )

    locker["reservation"] = reservation
    locker["usage"] = usage
    return locker


def merge_locker_data():
    cleanup_expired_states()

    info_items = api_get(LOCKER_INFO_URL)
    realtime_items = api_get(LOCKER_REALTIME_URL)

    info_map = {}
    realtime_map = {}

    for item in info_items:
        locker_id = str(item.get("stlckId", "")).strip()
        if not locker_id:
            continue

        info_map[locker_id] = {
            "id": locker_id,
            "name": item.get("stlckRprsPstnNm", "이름없음"),
            "detail_name": item.get("stlckDtlPstnNm", ""),
            "address": item.get("fcltRoadNmAddr", "") or item.get("fcltLotnoAddr", ""),
            "lat": safe_float(item.get("lat")),
            "lng": safe_float(item.get("lot")),
            "total_count": safe_int(item.get("stlckCnt")),
            "region": item.get("lclgvNm", ""),
            "district": item.get("sggNm", ""),
            "free_time": item.get("freeUztznHr", ""),
            "wkdy_begin": item.get("wkdyOperBgngTm", ""),
            "wkdy_end": item.get("wkdyOperEndTm", ""),
            "manager": item.get("mngInstNm", ""),
            "contact": item.get("custCntrTelno", "")
        }

    for item in realtime_items:
        locker_id = str(item.get("stlckId", "")).strip()
        if not locker_id:
            continue

        small_available = safe_int(item.get("usePsbltySmlszStlckCnt"))
        medium_available = safe_int(item.get("usePsbltyMdmszStlckCnt"))
        large_available = safe_int(item.get("usePsbltyLrgszStlckCnt"))
        available_total = small_available + medium_available + large_available

        realtime_map[locker_id] = {
            "small_available": small_available,
            "medium_available": medium_available,
            "large_available": large_available,
            "available_total": available_total
        }

    all_ids = set(info_map.keys()) | set(realtime_map.keys())
    merged = []

    for locker_id in all_ids:
        info = info_map.get(locker_id, {})
        realtime = realtime_map.get(locker_id, {})

        total_count = info.get("total_count", 0)
        available_total = realtime.get("available_total", 0)

        locker = {
            "id": locker_id,
            "name": info.get("name", "이름없음"),
            "detail_name": info.get("detail_name", ""),
            "address": info.get("address", ""),
            "lat": info.get("lat", 0.0),
            "lng": info.get("lng", 0.0),
            "total_count": total_count,
            "small_available": realtime.get("small_available", 0),
            "medium_available": realtime.get("medium_available", 0),
            "large_available": realtime.get("large_available", 0),
            "available_total": available_total,
            "region": info.get("region", ""),
            "district": info.get("district", ""),
            "free_time": info.get("free_time", ""),
            "wkdy_begin": info.get("wkdy_begin", ""),
            "wkdy_end": info.get("wkdy_end", ""),
            "manager": info.get("manager", ""),
            "contact": info.get("contact", "")
        }

        locker = apply_state_overlay(locker)
        locker["congestion"] = calculate_congestion(locker["total_count"], locker["available_total"])
        locker["next_end_info"] = calculate_next_end_info(locker["total_count"], locker["available_total"])

        merged.append(locker)

    return merged


def get_locker_by_id(locker_id):
    lockers = merge_locker_data()
    for locker in lockers:
        if str(locker["id"]) == str(locker_id):
            return locker
    return None


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/lockers")
def api_lockers():
    try:
        return jsonify(merge_locker_data())
    except Exception as e:
        return jsonify({"error": f"실시간 API 처리 실패: {str(e)}"}), 500


@app.route("/api/price")
def api_price():
    minutes = safe_int(request.args.get("minutes"), BASE_MINUTES)
    return jsonify({
        "minutes": minutes,
        "price": calculate_price(minutes),
        "base_minutes": BASE_MINUTES,
        "base_price": BASE_PRICE,
        "extra_unit_minutes": EXTRA_UNIT_MINUTES,
        "extra_unit_price": EXTRA_UNIT_PRICE
    })


@app.route("/api/reserve", methods=["POST"])
def api_reserve():
    cleanup_expired_states()

    data = request.get_json()
    locker_id = str(data.get("locker_id", "")).strip()
    size = data.get("size")
    minutes = safe_int(data.get("minutes"), 10)

    if locker_id == "":
        return jsonify({"success": False, "message": "보관함 정보가 올바르지 않습니다."}), 400

    if size not in ["small", "medium", "large"]:
        return jsonify({"success": False, "message": "보관함 크기를 선택하세요."}), 400

    if minutes != 10:
        return jsonify({"success": False, "message": "초기 예약은 10분만 가능합니다."}), 400

    if locker_id in reservations:
        return jsonify({"success": False, "message": "이미 예약 중입니다."}), 400

    if locker_id in active_usages:
        return jsonify({"success": False, "message": "이미 사용 중인 보관함입니다."}), 400

    locker = get_locker_by_id(locker_id)
    if not locker:
        return jsonify({"success": False, "message": "보관함을 찾을 수 없습니다."}), 404

    available = locker.get(f"{size}_available", 0)
    if available <= 0:
        return jsonify({"success": False, "message": "선택한 크기의 사용 가능 칸이 없습니다."}), 400

    reserved_at = now_kst()
    expires_at = reserved_at + timedelta(minutes=10)

    reservations[locker_id] = {
        "locker_id": locker_id,
        "locker_name": locker["name"],
        "size": size,
        "minutes": 10,
        "extended": False,
        "reserved_at": to_iso(reserved_at),
        "expires_at": to_iso(expires_at)
    }

    return jsonify({
        "success": True,
        "message": f"{locker['name']} {size} 보관함이 10분 예약되었습니다."
    })


@app.route("/api/reserve/extend", methods=["POST"])
def api_extend_reservation():
    cleanup_expired_states()

    data = request.get_json()
    locker_id = str(data.get("locker_id", "")).strip()

    if locker_id not in reservations:
        return jsonify({"success": False, "message": "연장할 예약이 없습니다."}), 404

    reservation = reservations[locker_id]

    if reservation["extended"]:
        return jsonify({"success": False, "message": "예약 연장은 1회만 가능합니다."}), 400

    current_expires = from_iso(reservation["expires_at"])
    reserved_at = from_iso(reservation["reserved_at"])
    new_expires = current_expires + timedelta(minutes=10)

    total_minutes = int((new_expires - reserved_at).total_seconds() // 60)
    if total_minutes > 20:
        return jsonify({"success": False, "message": "예약은 최대 20분까지만 가능합니다."}), 400

    reservation["expires_at"] = to_iso(new_expires)
    reservation["minutes"] = total_minutes
    reservation["extended"] = True

    return jsonify({
        "success": True,
        "message": f"예약이 10분 연장되었습니다. 현재 총 {total_minutes}분입니다."
    })


@app.route("/api/reserve/cancel", methods=["POST"])
def api_cancel_reservation():
    cleanup_expired_states()

    data = request.get_json()
    locker_id = str(data.get("locker_id", "")).strip()

    if locker_id not in reservations:
        return jsonify({"success": False, "message": "취소할 예약이 없습니다."}), 404

    del reservations[locker_id]
    return jsonify({"success": True, "message": "예약이 취소되었습니다."})


@app.route("/api/use/start", methods=["POST"])
def api_start_use():
    cleanup_expired_states()

    data = request.get_json()
    locker_id = str(data.get("locker_id", "")).strip()
    size = data.get("size")
    use_minutes = safe_int(data.get("use_minutes"), BASE_MINUTES)

    if locker_id == "":
        return jsonify({"success": False, "message": "보관함 정보가 올바르지 않습니다."}), 400

    if size not in ["small", "medium", "large"]:
        return jsonify({"success": False, "message": "보관함 크기를 선택하세요."}), 400

    if locker_id in active_usages:
        return jsonify({"success": False, "message": "이미 사용 중입니다."}), 400

    if locker_id in reservations:
        return jsonify({"success": False, "message": "예약 중인 보관함입니다. 예약을 취소하거나 예약 만료 후 이용하세요."}), 400

    locker = get_locker_by_id(locker_id)
    if not locker:
        return jsonify({"success": False, "message": "보관함을 찾을 수 없습니다."}), 404

    available = locker.get(f"{size}_available", 0)
    if available <= 0:
        return jsonify({"success": False, "message": "선택한 크기의 사용 가능 칸이 없습니다."}), 400

    starts_at = now_kst()
    ends_at = starts_at + timedelta(minutes=use_minutes)
    price = calculate_price(use_minutes)

    active_usages[locker_id] = {
        "locker_id": locker_id,
        "locker_name": locker["name"],
        "size": size,
        "use_minutes": use_minutes,
        "price": price,
        "payment_method": None,
        "paid": False,
        "unlock_status": "locked",
        "starts_at": to_iso(starts_at),
        "ends_at": to_iso(ends_at)
    }

    return jsonify({
        "success": True,
        "message": f"{locker['name']} {size} 보관함 사용이 시작되었습니다.",
        "price": price
    })


@app.route("/api/use/cancel", methods=["POST"])
def api_cancel_use():
    cleanup_expired_states()

    data = request.get_json()
    locker_id = str(data.get("locker_id", "")).strip()

    if locker_id not in active_usages:
        return jsonify({"success": False, "message": "현재 사용 중인 정보가 없습니다."}), 404

    del active_usages[locker_id]
    return jsonify({"success": True, "message": "사용이 종료되었습니다."})


@app.route("/api/pay", methods=["POST"])
def api_pay():
    cleanup_expired_states()

    data = request.get_json()
    locker_id = str(data.get("locker_id", "")).strip()
    payment_method = data.get("payment_method")
    target_type = data.get("target_type")  # reservation or usage

    if payment_method not in ["card", "cash"]:
        return jsonify({"success": False, "message": "결제 수단을 선택하세요."}), 400

    if target_type == "usage":
        if locker_id not in active_usages:
            return jsonify({"success": False, "message": "결제할 사용 정보가 없습니다."}), 404

        usage = active_usages[locker_id]
        usage["payment_method"] = payment_method
        usage["paid"] = True

        payments.append({
            "locker_id": locker_id,
            "locker_name": usage["locker_name"],
            "target_type": "usage",
            "payment_method": payment_method,
            "amount": usage["price"],
            "paid_at": to_iso(now_kst())
        })

        return jsonify({
            "success": True,
            "message": f"{'카드' if payment_method == 'card' else '현금'} 결제가 완료되었습니다.",
            "amount": usage["price"]
        })

    elif target_type == "reservation":
        if locker_id not in reservations:
            return jsonify({"success": False, "message": "결제할 예약 정보가 없습니다."}), 404

        # 예약 결제는 시연용 고정금액
        amount = 1000

        payments.append({
            "locker_id": locker_id,
            "locker_name": reservations[locker_id]["locker_name"],
            "target_type": "reservation",
            "payment_method": payment_method,
            "amount": amount,
            "paid_at": to_iso(now_kst())
        })

        return jsonify({
            "success": True,
            "message": f"{'카드' if payment_method == 'card' else '현금'} 예약 결제가 완료되었습니다.",
            "amount": amount
        })

    return jsonify({"success": False, "message": "결제 대상이 올바르지 않습니다."}), 400


@app.route("/api/unlock", methods=["POST"])
def api_unlock():
    cleanup_expired_states()

    data = request.get_json()
    locker_id = str(data.get("locker_id", "")).strip()
    target_type = data.get("target_type")  # reservation or usage

    if target_type == "usage":
        if locker_id not in active_usages:
            return jsonify({"success": False, "message": "사용 정보가 없습니다."}), 404

        usage = active_usages[locker_id]
        if not usage["paid"]:
            return jsonify({"success": False, "message": "결제 후 원격 잠금 해제가 가능합니다."}), 400

        usage["unlock_status"] = "unlocked"
        return jsonify({"success": True, "message": "사용 보관함 원격 잠금 해제가 완료되었습니다."})

    elif target_type == "reservation":
        if locker_id not in reservations:
            return jsonify({"success": False, "message": "예약 정보가 없습니다."}), 404

        # 예약 잠금 해제는 시연용 허용
        return jsonify({"success": True, "message": "예약 보관함 원격 잠금 해제가 완료되었습니다."})

    return jsonify({"success": False, "message": "잠금 해제 대상이 올바르지 않습니다."}), 400


if __name__ == "__main__":
    app.run(debug=True)