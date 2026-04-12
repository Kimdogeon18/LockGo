from __future__ import annotations

import math
import os
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import pandas as pd
import requests
from flask import Flask, jsonify, render_template, request
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / 'data'

# 공공 API
PUBLIC_API_BASE = "https://apis.data.go.kr/B551982/psl_v2"
PUBLIC_API_KEY = os.getenv(
    "PUBLIC_API_KEY",
    "여기에_네_일반_인증키_입력"
)

# 공공 엑셀 fallback
PUBLIC_FILE = os.getenv('PUBLIC_LOCKER_FILE', str(DATA_DIR / 'locker_info.xlsx'))
DETAIL_FILE = os.getenv('PUBLIC_LOCKER_DETAIL_FILE', str(DATA_DIR / 'locker_detail_info.xlsx'))
REALTIME_FILE = os.getenv('PUBLIC_LOCKER_REALTIME_FILE', str(DATA_DIR / 'locker_realtime_use.xlsx'))

# 민간/후보지 엑셀
PRIVATE_FILE = os.getenv(
    'PRIVATE_LOCKER_FILE',
    str(DATA_DIR / '모텔_호텔_편의점_300샘플.xlsx')
)

app = Flask(__name__)

# 메모리 캐시
PUBLIC_EXCEL_CACHE: list = []
PRIVATE_EXCEL_CACHE: list = []
PUBLIC_API_CACHE: list = []
PUBLIC_API_CACHE_AT: float = 0.0
PUBLIC_API_CACHE_TTL = 600


@dataclass
class Locker:
    id: str
    name: str
    category: str
    source: str
    region: str
    address: str
    lat: float
    lng: float
    small_available: int
    medium_available: int
    large_available: int
    total_count: int
    available_count: int
    occupancy_rate: float
    base_price: int
    extra_30_price: int
    open_hours: str
    move_enabled: bool
    note: str = ''
    detail_location: str = ''
    control_type: str = ''
    payment_methods: str = ''
    updated_at: str = ''


def safe_int(value: Any, default: int = 0) -> int:
    try:
        if pd.isna(value):
            return default
        return int(float(value))
    except Exception:
        return default


def safe_float(value: Any, default: float = 0.0) -> float:
    try:
        if pd.isna(value):
            return default
        return float(value)
    except Exception:
        return default


def normalize_columns(df: pd.DataFrame) -> pd.DataFrame:
    df = df.copy()
    df.columns = [str(c).strip() for c in df.columns]
    return df


def haversine(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1))
        * math.cos(math.radians(lat2))
        * math.sin(dlon / 2) ** 2
    )
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return r * c


def size_available(locker: Locker, size: str) -> int:
    return {
        'small': locker.small_available,
        'medium': locker.medium_available,
        'large': locker.large_available,
    }.get(size, locker.small_available)


def calc_price(base_price: int, extra_30_price: int, minutes: int) -> int:
    if minutes <= 240:
        return base_price
    extra = math.ceil((minutes - 240) / 60)
    return base_price + extra * extra_30_price


def calc_move_price(option: str, distance_km: float, size: str) -> tuple[int, str]:
    if option == 'none':
        return 0, '이동 없음'
    size_multiplier = {'small': 1.0, 'medium': 1.2, 'large': 1.6}.get(size, 1.0)
    base = 1200 if option == 'economy' else 2200
    distance_component = 400 * max(1, math.ceil(distance_km))
    price = int((base + distance_component) * size_multiplier)
    eta = '2~4시간 예상' if option == 'economy' else '40~90분 예상'
    return price, eta


def congestion_label(rate: float) -> str:
    if rate >= 0.8:
        return '혼잡'
    if rate >= 0.5:
        return '보통'
    return '여유'


def to_payload(
    locker: Locker,
    minutes: int = 240,
    move_option: str = 'none',
    start_lat: float | None = None,
    start_lng: float | None = None,
    end_lat: float | None = None,
    end_lng: float | None = None,
    size: str = 'small',
) -> dict[str, Any]:
    locker_dict = asdict(locker)
    storage_price = calc_price(locker.base_price, locker.extra_30_price, minutes)

    move_distance = 0.0
    if move_option != 'none' and end_lat is not None and end_lng is not None:
        move_distance = haversine(locker.lat, locker.lng, end_lat, end_lng)

    move_price, move_eta = calc_move_price(move_option, move_distance, size)

    locker_dict.update({
        'storage_price': storage_price,
        'move_price': move_price,
        'move_eta': move_eta,
        'total_price': storage_price + move_price,
        'move_distance_km': round(move_distance, 2),
        'congestion_label': congestion_label(locker.occupancy_rate),
        'availability_for_size': size_available(locker, size),
    })

    if start_lat is not None and start_lng is not None:
        locker_dict['distance_from_start_km'] = round(
            haversine(start_lat, start_lng, locker.lat, locker.lng), 2
        )

    if end_lat is not None and end_lng is not None:
        locker_dict['distance_to_end_km'] = round(
            haversine(locker.lat, locker.lng, end_lat, end_lng), 2
        )

    return locker_dict


def travel_score(
    locker: Locker,
    start_lat: float,
    start_lng: float,
    end_lat: float | None,
    end_lng: float | None,
    size: str,
) -> float:
    distance_from_start = haversine(start_lat, start_lng, locker.lat, locker.lng)
    score = distance_from_start * 2
    if end_lat is not None and end_lng is not None:
        score += haversine(locker.lat, locker.lng, end_lat, end_lng) * 0.9
    score -= size_available(locker, size) * 0.7
    score += locker.occupancy_rate * 3.0
    return score


def fetch_api_items(path: str, max_pages: int = 10, num_of_rows: int = 20) -> list[dict]:
    all_items: list[dict] = []

    session = requests.Session()
    retry = Retry(
        total=3,
        connect=3,
        read=3,
        backoff_factor=1.5,
        status_forcelist=[429, 500, 502, 503, 504],
        allowed_methods=["GET"],
    )
    adapter = HTTPAdapter(max_retries=retry)
    session.mount("https://", adapter)
    session.mount("http://", adapter)

    headers = {
        "User-Agent": "Mozilla/5.0",
        "Accept": "application/json, text/plain, */*",
        "Connection": "close",
    }

    for page in range(1, max_pages + 1):
        url = f"{PUBLIC_API_BASE}/{path}"
        params = {
            "serviceKey": PUBLIC_API_KEY,
            "pageNo": page,
            "numOfRows": num_of_rows,
            "type": "json",
        }

        print(f"\n[API 호출] {url}", flush=True)
        print(f"[API 파라미터] {params}", flush=True)

        try:
            res = session.get(url, params=params, headers=headers, timeout=(10, 60))
            print("[API 상태코드] =", res.status_code, flush=True)
            print("[API 응답 앞부분] =", res.text[:300], flush=True)

            res.raise_for_status()
            data = res.json()

            response = data.get("response", {})
            body = response.get("body", {})
            items = body.get("items", {})

            if isinstance(items, dict):
                item = items.get("item", [])
            else:
                item = []

            if isinstance(item, dict):
                item = [item]

            if not item:
                print(f"[{path}] page {page} 데이터 없음 -> 종료", flush=True)
                break

            print(f"[{path}] page {page} item 개수 =", len(item), flush=True)
            all_items.extend(item)

            total_count = body.get("totalCount")
            if total_count is not None:
                try:
                    total_count = int(total_count)
                    if len(all_items) >= total_count:
                        print(f"[{path}] totalCount 도달 -> 종료", flush=True)
                        break
                except Exception:
                    pass

            time.sleep(0.4)

        except Exception as e:
            print(f"[{path}] page {page} 호출 오류 =", e, flush=True)
            break

    print(f"[{path}] 최종 수집 개수 =", len(all_items), flush=True)
    return all_items


def load_public_lockers_excel(info_path: str, detail_path: str, realtime_path: str) -> list[Locker]:
    global PUBLIC_EXCEL_CACHE

    if PUBLIC_EXCEL_CACHE:
        print('공공 엑셀 메모리 캐시 사용 =', len(PUBLIC_EXCEL_CACHE), flush=True)
        return PUBLIC_EXCEL_CACHE

    info_p, detail_p, realtime_p = Path(info_path), Path(detail_path), Path(realtime_path)

    print('공공 엑셀 존재 여부 =', info_p.exists(), detail_p.exists(), realtime_p.exists(), flush=True)

    if not (info_p.exists() and detail_p.exists() and realtime_p.exists()):
        print('공공 엑셀 파일 중 누락 있음', flush=True)
        return []

    try:
        if info_p.suffix.lower() in {'.xlsx', '.xls'}:
            info = pd.read_excel(info_p)
        else:
            info = pd.read_csv(info_p)

        if detail_p.suffix.lower() in {'.xlsx', '.xls'}:
            detail = pd.read_excel(detail_p)
        else:
            detail = pd.read_csv(detail_p)

        if realtime_p.suffix.lower() in {'.xlsx', '.xls'}:
            realtime = pd.read_excel(realtime_p)
        else:
            realtime = pd.read_csv(realtime_p)

        info = normalize_columns(info)
        detail = normalize_columns(detail)
        realtime = normalize_columns(realtime)

        print('공공 엑셀 행 수 =', len(info), len(detail), len(realtime), flush=True)

        info = info.rename(columns={'보관함ID': 'locker_id'})
        detail = detail.rename(columns={'보관함 ID': 'locker_id'})
        realtime = realtime.rename(columns={'보관함ID': 'locker_id'})

        merged = (
            info.merge(detail, on='locker_id', how='left', suffixes=('', '_detail'))
            .merge(realtime, on='locker_id', how='left', suffixes=('', '_rt'))
        )

        records: list[Locker] = []

        for _, row in merged.iterrows():
            total_count = safe_int(row.get('보관함개수'), 0)
            small_available = safe_int(row.get('사용가능소형보관함수'), 0)
            medium_available = safe_int(row.get('사용가능중형보관함수'), 0)
            large_available = safe_int(row.get('사용가능대형보관함수'), 0)
            available_count = safe_int(
                row.get('총사용가능보관함수'),
                small_available + medium_available + large_available
            )

            if total_count <= 0:
                total_count = max(available_count, small_available + medium_available + large_available)

            occupancy_rate = 0.0 if total_count <= 0 else max(
                0.0, min(1.0, 1 - (available_count / total_count))
            )

            records.append(
                Locker(
                    id=str(row.get('locker_id')),
                    name=str(row.get('보관함대표위치명') or row.get('보관함 이름') or row.get('locker_id')),
                    category='공공보관함',
                    source='공공데이터 엑셀',
                    region=f"{row.get('시도명', '')} {row.get('시군구명', '')}".strip(),
                    address=str(row.get('시설도로명주소') or row.get('시설지번주소') or ''),
                    lat=safe_float(row.get('위도')),
                    lng=safe_float(row.get('경도')),
                    small_available=small_available,
                    medium_available=medium_available,
                    large_available=large_available,
                    total_count=total_count,
                    available_count=available_count,
                    occupancy_rate=occupancy_rate,
                    base_price=3000,
                    extra_30_price=500,
                    open_hours='공공 엑셀 기준 운영시간',
                    move_enabled=True,
                    note='공공 엑셀 fallback 보관소',
                    detail_location=str(row.get('보관함상세위치명') or ''),
                    control_type=str(row.get('제어방식 구분') or ''),
                    payment_methods=str(row.get('결제수단') or ''),
                    updated_at=str(row.get('기준일자') or ''),
                )
            )

        filtered = [x for x in records if x.lat and x.lng]
        PUBLIC_EXCEL_CACHE = filtered

        print('좌표 있는 공공 엑셀 보관소 수 =', len(filtered), flush=True)
        return filtered

    except Exception as e:
        print('공공 엑셀 로드 실패 =', e, flush=True)
        return []


def load_public_lockers_api() -> list[Locker]:
    global PUBLIC_API_CACHE, PUBLIC_API_CACHE_AT

    now = time.time()
    if PUBLIC_API_CACHE and (now - PUBLIC_API_CACHE_AT) < PUBLIC_API_CACHE_TTL:
        print('공공 API 메모리 캐시 사용 =', len(PUBLIC_API_CACHE), flush=True)
        return PUBLIC_API_CACHE

    if not PUBLIC_API_KEY or "여기에_" in PUBLIC_API_KEY:
        print('공공 API 키가 설정되지 않았습니다. 공공 엑셀 fallback 시도', flush=True)
        return load_public_lockers_excel(PUBLIC_FILE, DETAIL_FILE, REALTIME_FILE)

    try:
        info_items = fetch_api_items("locker_info_v2", max_pages=10, num_of_rows=20)
        detail_items = fetch_api_items("locker_detail_info_v2", max_pages=10, num_of_rows=20)
        realtime_items = fetch_api_items("locker_realtime_use_v2", max_pages=10, num_of_rows=20)

        print("info 개수 =", len(info_items), flush=True)
        print("detail 개수 =", len(detail_items), flush=True)
        print("realtime 개수 =", len(realtime_items), flush=True)

        if not info_items:
            print('locker_info_v2 데이터가 0건입니다. 공공 엑셀 fallback 시도', flush=True)
            return load_public_lockers_excel(PUBLIC_FILE, DETAIL_FILE, REALTIME_FILE)

        info_df = normalize_columns(pd.DataFrame(info_items))
        detail_df = normalize_columns(pd.DataFrame(detail_items)) if detail_items else pd.DataFrame()
        realtime_df = normalize_columns(pd.DataFrame(realtime_items)) if realtime_items else pd.DataFrame()

        if "보관함ID" in info_df.columns:
            info_df = info_df.rename(columns={"보관함ID": "locker_id"})
        elif "보관함Id" in info_df.columns:
            info_df = info_df.rename(columns={"보관함Id": "locker_id"})
        elif "lockerId" in info_df.columns:
            info_df = info_df.rename(columns={"lockerId": "locker_id"})

        if not detail_df.empty:
            if "보관함 ID" in detail_df.columns:
                detail_df = detail_df.rename(columns={"보관함 ID": "locker_id"})
            elif "보관함ID" in detail_df.columns:
                detail_df = detail_df.rename(columns={"보관함ID": "locker_id"})
            elif "lockerId" in detail_df.columns:
                detail_df = detail_df.rename(columns={"lockerId": "locker_id"})

        if not realtime_df.empty:
            if "보관함ID" in realtime_df.columns:
                realtime_df = realtime_df.rename(columns={"보관함ID": "locker_id"})
            elif "보관함Id" in realtime_df.columns:
                realtime_df = realtime_df.rename(columns={"보관함Id": "locker_id"})
            elif "lockerId" in realtime_df.columns:
                realtime_df = realtime_df.rename(columns={"lockerId": "locker_id"})

        merged = info_df.copy()

        if not detail_df.empty and "locker_id" in detail_df.columns:
            merged = merged.merge(detail_df, on="locker_id", how="left", suffixes=("", "_detail"))

        if not realtime_df.empty and "locker_id" in realtime_df.columns:
            merged = merged.merge(realtime_df, on="locker_id", how="left", suffixes=("", "_rt"))

        print("병합 후 행 수 =", len(merged), flush=True)

        records: list[Locker] = []

        for _, row in merged.iterrows():
            lat = safe_float(row.get("위도") or row.get("latitude") or row.get("lat"))
            lng = safe_float(row.get("경도") or row.get("longitude") or row.get("lng"))

            if not lat or not lng:
                continue

            small_available = safe_int(row.get("사용가능소형보관함수"), 2)
            medium_available = safe_int(row.get("사용가능중형보관함수"), 1)
            large_available = safe_int(row.get("사용가능대형보관함수"), 0)

            available_count = safe_int(
                row.get("총사용가능보관함수"),
                small_available + medium_available + large_available
            )

            total_count = safe_int(
                row.get("보관함개수"),
                max(available_count, small_available + medium_available + large_available)
            )

            if total_count <= 0:
                total_count = max(available_count, small_available + medium_available + large_available)

            occupancy_rate = 0.0 if total_count <= 0 else max(
                0.0, min(1.0, 1 - (available_count / total_count))
            )

            records.append(
                Locker(
                    id=str(row.get("locker_id") or f"public-{len(records) + 1}"),
                    name=str(row.get("보관함대표위치명") or row.get("보관함상세위치명") or row.get("locker_id") or "공공보관함"),
                    category="공공보관함",
                    source="공공데이터 API",
                    region=f"{row.get('시도명', '')} {row.get('시군구명', '')}".strip(),
                    address=str(row.get("시설도로명주소") or row.get("시설지번주소") or ""),
                    lat=lat,
                    lng=lng,
                    small_available=small_available,
                    medium_available=medium_available,
                    large_available=large_available,
                    total_count=total_count,
                    available_count=available_count,
                    occupancy_rate=occupancy_rate,
                    base_price=3000,
                    extra_30_price=500,
                    open_hours="공공 API 기준 운영시간",
                    move_enabled=True,
                    note="공공 API 기반 보관소",
                    detail_location=str(row.get("보관함상세위치명") or ""),
                    control_type=str(row.get("제어방식 구분") or ""),
                    payment_methods=str(row.get("결제수단") or ""),
                    updated_at=str(row.get("기준일자") or ""),
                )
            )

        print("좌표 있는 공공 보관소 수 =", len(records), flush=True)

        PUBLIC_API_CACHE = records
        PUBLIC_API_CACHE_AT = time.time()

        return records

    except Exception as e:
        print('공공 API 호출 오류 =', e, flush=True)
        print('공공 엑셀 fallback 시도', flush=True)
        return load_public_lockers_excel(PUBLIC_FILE, DETAIL_FILE, REALTIME_FILE)


def load_private_lockers(path: str) -> list[Locker]:
    global PRIVATE_EXCEL_CACHE

    if PRIVATE_EXCEL_CACHE:
        print('민간/후보지 엑셀 메모리 캐시 사용 =', len(PRIVATE_EXCEL_CACHE), flush=True)
        return PRIVATE_EXCEL_CACHE

    p = Path(path)
    print('민간/후보지 엑셀 경로 =', p, flush=True)
    print('민간/후보지 엑셀 존재 여부 =', p.exists(), flush=True)

    if not p.exists():
        print('민간/후보지 엑셀 파일 없음 -> 0건 처리', flush=True)
        return []

    if p.suffix.lower() in {'.xlsx', '.xls'}:
        df = pd.read_excel(p)
    else:
        df = pd.read_csv(p)

    df = normalize_columns(df)
    print('민간/후보지 엑셀 행 수 =', len(df), flush=True)

    results: list[Locker] = []

    for _, row in df.iterrows():
        search_type = str(row.get('검색유형') or '').strip()
        name = str(row.get('장소명') or '민간 보관 후보지')
        category_text = str(row.get('카테고리') or '')
        road_addr = str(row.get('도로명주소') or '')
        jibun_addr = str(row.get('지번주소') or '')
        address = road_addr if road_addr and road_addr != 'nan' else jibun_addr

        lat = safe_float(row.get('위도'))
        lng = safe_float(row.get('경도'))

        if not lat or not lng:
            continue

        if '편의점' in search_type:
            category = '후보지'
            base_price = 2500
            extra_price = 500
            note = '편의점 기반 제휴 후보지'
        elif '호텔' in search_type or '모텔' in search_type:
            category = '민간보관소'
            base_price = 4000
            extra_price = 1000
            note = '숙박업소 기반 제휴 보관 후보지'
        else:
            category = '민간보관소'
            base_price = 3500
            extra_price = 500
            note = '민간 보관 후보지'

        results.append(
            Locker(
                id=str(row.get('장소ID') or f'private-{len(results) + 1}'),
                name=name,
                category=category,
                source=search_type or '민간/후보지 엑셀',
                region='서울',
                address=address,
                lat=lat,
                lng=lng,
                small_available=2,
                medium_available=1,
                large_available=1,
                total_count=4,
                available_count=4,
                occupancy_rate=0.0,
                base_price=base_price,
                extra_30_price=extra_price,
                open_hours='24시간 또는 현장 확인',
                move_enabled=True,
                note=note,
                detail_location=category_text,
                control_type='현장 운영',
                payment_methods='현장 확인',
                updated_at='',
            )
        )

    PRIVATE_EXCEL_CACHE = results
    print('좌표 있는 민간/후보지 수 =', len(results), flush=True)
    return results


def get_all_lockers() -> list[Locker]:
    try:
        public_items = load_public_lockers_api()
    except Exception as e:
        print('공공 데이터 로드 실패 =', e, flush=True)
        public_items = []

    try:
        private_items = load_private_lockers(PRIVATE_FILE)
    except Exception as e:
        print('민간/후보지 엑셀 로드 실패 =', e, flush=True)
        private_items = []

    print('공공 보관소 수 =', len(public_items), flush=True)
    print('민간/후보지 수 =', len(private_items), flush=True)

    all_items = public_items + private_items
    print('전체 보관소 수 =', len(all_items), flush=True)
    return all_items


def normalize_category(category: str) -> str:
    return (category or '').strip().lower()


@app.route('/')
def index() -> str:
    return render_template('index.html')


@app.route('/api/debug-lockers')
def api_debug_lockers():
    lockers = get_all_lockers()
    return jsonify({
        'count': len(lockers),
        'sample': [asdict(x) for x in lockers[:10]]
    })


@app.route('/api/lockers')
def api_lockers():
    try:
        minutes = request.args.get('minutes', default=240, type=int) or 240
        move_option = request.args.get('move_option', 'none')
        size = request.args.get('size', 'small')
        start_lat = request.args.get('start_lat', type=float)
        start_lng = request.args.get('start_lng', type=float)
        end_lat = request.args.get('end_lat', type=float)
        end_lng = request.args.get('end_lng', type=float)
        category_raw = request.args.get('category', '')
        category = normalize_category(category_raw)

        lockers = get_all_lockers()

        if category and category not in {'all', '전체', '전체보기', '전체 보기', 'all view'}:
            lockers = [
                x for x in lockers
                if category in x.category.lower() or category in x.source.lower()
            ]

        payload = [
            to_payload(
                x,
                minutes=minutes,
                move_option=move_option,
                start_lat=start_lat,
                start_lng=start_lng,
                end_lat=end_lat,
                end_lng=end_lng,
                size=size,
            )
            for x in lockers
        ]

        payload = [x for x in payload if int(x.get('availability_for_size', 0)) > 0]

        if start_lat is not None and start_lng is not None:
            payload.sort(key=lambda x: (
                x.get('distance_from_start_km', 999999),
                -x.get('availability_for_size', 0),
                x.get('total_price', 999999),
            ))
        else:
            payload.sort(key=lambda x: (
                -x.get('availability_for_size', 0),
                x.get('total_price', 999999),
            ))

        print('api_lockers 반환 수 =', len(payload), flush=True)
        return jsonify(payload)

    except Exception as e:
        print("api_lockers 오류 =", e, flush=True)
        return jsonify([])


@app.route('/api/recommend')
def api_recommend():
    start_lat = request.args.get('start_lat', type=float)
    start_lng = request.args.get('start_lng', type=float)
    end_lat = request.args.get('end_lat', type=float)
    end_lng = request.args.get('end_lng', type=float)
    minutes = request.args.get('minutes', default=240, type=int) or 240
    move_option = request.args.get('move_option', 'none')
    size = request.args.get('size', 'small')

    if start_lat is None or start_lng is None:
        return jsonify({'error': 'start_lat, start_lng가 필요합니다.'}), 400

    lockers = [x for x in get_all_lockers() if size_available(x, size) > 0]
    ranked = sorted(
        lockers,
        key=lambda x: travel_score(x, start_lat, start_lng, end_lat, end_lng, size)
    )[:6]

    recommendations = [
        to_payload(
            x,
            minutes=minutes,
            move_option=move_option,
            start_lat=start_lat,
            start_lng=start_lng,
            end_lat=end_lat,
            end_lng=end_lng,
            size=size,
        )
        for x in ranked
    ]

    summary = {
        'best_strategy': '최초 보관 위치 최적화',
        'message': '실시간 사용 가능 수와 출발지·목적지를 함께 계산해 추천했습니다.',
        'count': len(recommendations),
    }
    return jsonify({'summary': summary, 'recommendations': recommendations})


@app.route('/api/book', methods=['POST'])
def api_book():
    data = request.get_json(force=True)
    locker_id = data.get('locker_id')
    minutes = int(data.get('minutes', 240))
    move_option = data.get('move_option', 'none')
    size = data.get('size', 'small')

    locker = next((x for x in get_all_lockers() if x.id == locker_id), None)
    if locker is None:
        return jsonify({'error': '보관소를 찾을 수 없습니다.'}), 404

    if size_available(locker, size) <= 0:
        return jsonify({'error': '선택한 크기의 보관함이 없습니다.'}), 400

    start_lat = data.get('start_lat')
    start_lng = data.get('start_lng')
    end_lat = data.get('end_lat')
    end_lng = data.get('end_lng')

    payload = to_payload(
        locker,
        minutes=minutes,
        move_option=move_option,
        start_lat=float(start_lat) if start_lat else None,
        start_lng=float(start_lng) if start_lng else None,
        end_lat=float(end_lat) if end_lat else None,
        end_lng=float(end_lng) if end_lng else None,
        size=size,
    )

    message = (
        f"{locker.name} 예약이 완료되었습니다. "
        f"{size} 기준 사용 가능 {payload['availability_for_size']}칸, "
        f"총 예상 금액은 {payload['total_price']:,}원입니다."
    )
    return jsonify({'ok': True, 'message': message, 'booking': payload})


if __name__ == '__main__':
    print('=== Flask 서버 시작 ===', flush=True)
    print('BASE_DIR =', BASE_DIR, flush=True)
    print('DATA_DIR =', DATA_DIR, flush=True)
    print('PUBLIC_API_BASE =', PUBLIC_API_BASE, flush=True)
    print('PUBLIC_FILE =', PUBLIC_FILE, flush=True)
    print('DETAIL_FILE =', DETAIL_FILE, flush=True)
    print('REALTIME_FILE =', REALTIME_FILE, flush=True)
    print('PRIVATE_FILE =', PRIVATE_FILE, flush=True)

    # 선로딩
    try:
        print('민간/후보지 엑셀 선로딩 시작', flush=True)
        load_private_lockers(PRIVATE_FILE)
    except Exception as e:
        print('민간/후보지 선로딩 실패 =', e, flush=True)

    try:
        print('공공 엑셀 fallback 선로딩 시작', flush=True)
        load_public_lockers_excel(PUBLIC_FILE, DETAIL_FILE, REALTIME_FILE)
    except Exception as e:
        print('공공 엑셀 선로딩 실패 =', e, flush=True)

    app.run(debug=True)