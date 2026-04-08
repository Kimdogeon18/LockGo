from flask import Flask, render_template, jsonify
import pandas as pd
import math

app = Flask(__name__)

SEOUL_STATION = (37.5547, 126.9706)
YONGSAN_STATION = (37.5299, 126.9648)


def haversine(lat1, lon1, lat2, lon2):
    r = 6371.0
    lat1, lon1, lat2, lon2 = map(math.radians, [lat1, lon1, lat2, lon2])

    dlat = lat2 - lat1
    dlon = lon2 - lon1

    a = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    c = 2 * math.asin(math.sqrt(a))
    return r * c


def nearest_station(lat, lng):
    seoul_dist = haversine(lat, lng, SEOUL_STATION[0], SEOUL_STATION[1])
    yongsan_dist = haversine(lat, lng, YONGSAN_STATION[0], YONGSAN_STATION[1])

    if seoul_dist <= yongsan_dist:
        return "서울역", round(seoul_dist, 3)
    return "용산역", round(yongsan_dist, 3)


def clean_text(value):
    if pd.isna(value):
        return ""
    return str(value).replace("_x000D_\n", "\n").replace("_x000D_", "\n").strip()


@app.route("/")
def home():
    return render_template("index.html")


@app.route("/api/map-lockers")
def map_lockers():
    try:
        info_df = pd.read_excel("locker_info.xlsx")
        realtime_df = pd.read_excel("locker_realtime_use.xlsx")
        detail_df = pd.read_excel("locker_detail_info.xlsx")

        # detail 파일 컬럼명 맞추기
        detail_df = detail_df.rename(columns={
            "보관함 ID": "보관함ID",
            "보관함 이름": "보관함이름",
            "보관함 종류": "보관함종류",
            "이용요금 설명": "이용요금설명",
            "제어방식 구분": "제어방식구분",
            "이용방법 설명": "이용방법설명",
            "보관 제한 물품 설명": "보관제한물품설명"
        })

        # info + realtime
        merged = pd.merge(
            info_df,
            realtime_df,
            on=["지역코드", "광역지자체명", "보관함ID"],
            how="left"
        )

        # detail 일부 결합
        merged = pd.merge(
            merged,
            detail_df[[
                "보관함ID",
                "보관함이름",
                "보관함종류",
                "이용요금설명",
                "제어방식구분",
                "이용방법설명",
                "보관제한물품설명"
            ]],
            on="보관함ID",
            how="left"
        )

        records = []

        for _, row in merged.iterrows():
            lat = row.get("위도")
            lng = row.get("경도")

            if pd.isna(lat) or pd.isna(lng):
                continue

            station_name, dist_km = nearest_station(float(lat), float(lng))

            # 서울역 / 용산역 근처 2km 이내만 표시
            if dist_km > 2.0:
                continue

            total_count = int(row["보관함개수"]) if not pd.isna(row["보관함개수"]) else 0
            available_count = int(row["총사용가능보관함수"]) if not pd.isna(row["총사용가능보관함수"]) else 0

            item = {
                "locker_id": str(row["보관함ID"]),
                "name": clean_text(row.get("보관함대표위치명", "")),
                "detail_location": clean_text(row.get("보관함상세위치명", "")),
                "road_address": clean_text(row.get("시설도로명주소", "")),
                "jibun_address": clean_text(row.get("시설지번주소", "")),
                "lat": float(lat),
                "lng": float(lng),
                "total_count": total_count,
                "available_count": available_count,
                "large_available": int(row["사용가능대형보관함수"]) if not pd.isna(row.get("사용가능대형보관함수")) else 0,
                "medium_available": int(row["사용가능중형보관함수"]) if not pd.isna(row.get("사용가능중형보관함수")) else 0,
                "small_available": int(row["사용가능소형보관함수"]) if not pd.isna(row.get("사용가능소형보관함수")) else 0,
                "station_group": station_name,
                "distance_km": dist_km,
                "locker_type": clean_text(row.get("보관함종류", "")),
                "price_info": clean_text(row.get("이용요금설명", "")),
                "control_type": clean_text(row.get("제어방식구분", "")),
                "usage_info": clean_text(row.get("이용방법설명", "")),
                "limit_info": clean_text(row.get("보관제한물품설명", "")),
                "reservable": available_count > 0
            }

            records.append(item)

        records = sorted(records, key=lambda x: (x["station_group"], x["distance_km"], -x["available_count"]))
        return jsonify(records)

    except Exception as e:
        return jsonify({"error": str(e)})


if __name__ == "__main__":
    app.run(debug=True)