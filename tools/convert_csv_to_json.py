"""서울시 공중화장실 CSV(전체 25개 구) → data/toilets_seoul.json

- 기존 toilets_seoul_jung.json 과 같은 항목 이름을 씁니다 (app.js normalize() 그대로 사용).
- 기존 id(t001~t200)는 그대로 유지합니다 → 즐겨찾기·최근 본·좌표 캐시·샘플 제안이 깨지지 않게.
  · 중구 170건 = CSV의 중구 행 순서 그대로 t001~t170
  · 종로구 30건 = 이름으로 찾아 t171~t200
  · 나머지는 t201부터 순서대로
- 지하철역 화장실은 isSubway / subwayOperator / subwayStation 을 붙여 둡니다.
  (서울시 API가 되면 app.js가 같은 역의 J 항목을 숨기고, API가 안 되면 J 항목을 그대로 보여 줌)

사용법 (restie 폴더에서): python3 tools/convert_csv_to_json.py <입력 csv> data/toilets_seoul.json
"""
import csv
import json
import re
import sys

SRC, OUT = sys.argv[1], sys.argv[2]

GU_BY_CODE = {
    "3000000": "종로구", "3010000": "중구", "3020000": "용산구", "3030000": "성동구",
    "3040000": "광진구", "3050000": "동대문구", "3060000": "중랑구", "3070000": "성북구",
    "3080000": "강북구", "3090000": "도봉구", "3100000": "노원구", "3110000": "은평구",
    "3120000": "서대문구", "3130000": "마포구", "3140000": "양천구", "3150000": "강서구",
    "3160000": "구로구", "3170000": "금천구", "3180000": "영등포구", "3190000": "동작구",
    "3200000": "관악구", "3210000": "서초구", "3220000": "강남구", "3230000": "송파구",
    "3240000": "강동구",
}

# 기존 JSON의 종로구 30건 (t171~t200) — 이름으로 찾아 같은 id를 붙임
JONGNO_OLD = [
    "인왕산 누상지구 공중화장실(인왕 배드민턴장)", "인왕산 무악지구 공중화장실(인왕사 화장실)",
    "사직경로당 옆 공중화장실", "인왕산 청운지구(1)(서시정 화장실)", "인왕산 청운지구(2)(청운공원 화장실)",
    "수성동계곡 공중화장실", "창의문안내소 공중화장실(창의문 안내소 앞)", "삼청근린공원(관리실 옆)",
    "삼청근린공원(약수터 위)", "와룡공원(배드민턴장)", "경희궁공원", "숭인공원", "마로니에공원(지상1층)",
    "동묘공원", "탑골공원", "창덕공원", "지봉골어린이공원", "산마루놀이터", "종묘광장", "우정총국시민광장",
    "무궁화동산", "인왕산 청운지구(3)(청운공원 어린이놀이터 화장실)", "청운대안내소 공중화장실(청운대 안내소 앞)",
    "청운대쉼터 공중화장실", "사직단 공중화장실(사직공원)", "와룡공원(관리실옆)", "마로니에공원(지하1층)",
    "원서공원", "창이놀이터", "무악동배드민턴장 공중화장실",
]

RAIL_OPERATORS = [
    ("서울교통공사", "서울교통공사"),
    ("메트로9호선", "서울시메트로9호선"),
    ("9호선", "서울시메트로9호선"),
    ("한국철도공사", "한국철도공사"),
    ("코레일", "한국철도공사"),
    ("우이신설", "우이신설경전철"),
    ("신림선", "신림선"),
]


def clean(v):
    return re.sub(r"\s+", " ", str(v or "")).strip()


def fix_address(a, gu):
    a = clean(a)
    if not a or a in ("없음", "-"):
        return None
    a = a.replace("서을특별시", "서울특별시")
    a = re.sub(r"^서울시\s*", "서울특별시 ", a)
    a = re.sub(r"^서울\s+", "서울특별시 ", a)
    a = re.sub(r"^서울특별시(?=\S)", "서울특별시 ", a)                       # 서울특별시중랑구 → 띄어쓰기
    if re.match(r"^[가-힣]+구\s", a):                                         # '영등포구 …'로 시작
        a = "서울특별시 " + a
    if not a.startswith("서울특별시"):
        return a                                                             # 주소가 아닌 설명문(예: 공원 안 위치)
    a = re.sub(r"^(서울특별시 [가-힣]+구)(?=[가-힣0-9])", r"\1 ", a)           # 용산구한남대로 → 용산구 한남대로
    if not re.match(r"^서울특별시 [가-힣]+구(\s|$)", a):                       # 구가 빠진 주소 → 구 넣기
        a = a.replace("서울특별시", f"서울특별시 {gu}", 1)
    return a


def to_int(v):
    try:
        return int(float(str(v).strip()))
    except ValueError:
        return 0


def yes(v):
    return str(v).strip().upper() == "Y"


def fmt_phone(p):
    d = re.sub(r"\D", "", str(p or ""))
    if len(d) < 7:
        return None
    if d.startswith("02"):
        rest = d[2:]
        return f"02-{rest[:-4]}-{rest[-4:]}" if len(rest) >= 7 else d
    if len(d) in (10, 11):
        return f"{d[:3]}-{d[3:-4]}-{d[-4:]}"
    if len(d) == 8:                       # 1588-xxxx 같은 대표번호
        return f"{d[:4]}-{d[4:]}"
    return d


ALWAYS = re.compile(r"^(상시|24시간.*|24 ?시|연중무휴|00:?00\s*[~∼\-]\s*(24|00):?00|0?0\s*[~∼\-]\s*24시?|00:00~23:59)$")
RANGE = re.compile(r"(\d{1,2})(?:\s*[:시]\s*(\d{2})분?)?\s*시?\s*[~∼〜\-–`]+\s*(익일\s*)?(\d{1,2})(?:\s*[:시]\s*:?(\d{2})분?)?\s*시?")


def parse_hours(kind, detail):
    """→ (openHours, openHoursNote)
    openHours: '상시' | 'HH:MM~HH:MM' | 원문 | '정시' 등 — app.js parseHours()가 읽는 형태"""
    d = clean(detail)
    if d in (":~:", "-", "~", ":"):
        d = ""
    if d and ALWAYS.match(d.replace(" ", "")):
        return "상시", (d if d not in ("상시",) else None)
    m = RANGE.search(d) if d else None
    if m:
        h1, m1, h2, m2 = int(m[1]), int(m[2] or 0), int(m[4]), int(m[5] or 0)
        if m[3] and h2 < 24 and m1 < 60 and m2 < 60:                     # 08:00~익일05:00
            hours = f"{h1:02d}:{m1:02d}~익일 {h2:02d}:{m2:02d}"
            return hours, (d if d != hours else None)
        if h1 <= 24 and h2 <= 24 and m1 < 60 and m2 < 60:
            if (h2, m2) == (0, 0) and (h1, m1) != (0, 0):
                h2 = 24                                                    # 05:00~00:00 → 자정까지
            if (h1, m1) == (0, 0) and (h2, m2) in ((24, 0), (0, 0)):
                return "상시", None
            hours = f"{h1:02d}:{m1:02d}~{h2:02d}:{m2:02d}"
            note = d if d != hours else None
            return hours, note
    if d:
        return d, None
    kind = clean(kind)
    return (kind or ""), None


def subway_info(name, manager):
    op = next((label for key, label in RAIL_OPERATORS if key in manager), None)
    m = re.match(r"^(.+?)역\s*(\(|화장실|공중화장실|$|\d)", name)
    if not op and not (m and re.search(r"역\s*\(\d", name)):
        return None
    station = None
    if m:
        station = m[1].strip()
    elif op:                                   # '이태원', '삼각지(6)', '9호선 증미역 역사 내 화장실' 등
        s = re.sub(r"^(9호선|우이신설도시철도|우이신설|신림선)\s*", "", name)
        mm = re.match(r"^([가-힣A-Za-z0-9·]+?)(역|\(|\s|$)", s)
        station = mm[1] if mm else None
    if station:
        if station == "DDP":
            station = "동대문역사문화공원"
    return {"isSubway": True, "subwayOperator": op, "subwayStation": station}


rows = list(csv.DictReader(open(SRC, encoding="cp949")))
out, next_no = [], 201
jung_no, jongno_left = 1, {n: i for i, n in enumerate(JONGNO_OLD)}

for r in rows:
    gu = GU_BY_CODE.get(r["개방자치단체코드"])
    if not gu:
        continue
    name = clean(r["화장실명"])
    if gu == "중구" and jung_no <= 170:
        tid = f"t{jung_no:03d}"
        jung_no += 1
    elif gu == "종로구" and name in jongno_left:
        tid = f"t{171 + jongno_left.pop(name):03d}"
    else:
        tid = f"t{next_no:03d}" if next_no < 1000 else f"t{next_no}"
        next_no += 1

    hours, note = parse_hours(r["개방시간"], r["개방시간상세"])
    rec = {
        "id": tid,
        "district": gu,
        "name": name,
        "category": clean(r["구분명"]) or None,
        "roadAddress": fix_address(r["소재지도로명주소"], gu),
        "lotAddress": fix_address(r["소재지지번주소"], gu),
        "maleToilet": to_int(r["남성용-대변기수"]),
        "maleUrinal": to_int(r["남성용-소변기수"]),
        "maleDisabledToilet": to_int(r["남성용-장애인용대변기수"]),
        "maleDisabledUrinal": to_int(r["남성용-장애인용소변기수"]),
        "maleChildToilet": to_int(r["남성용-어린이용대변기수"]),
        "maleChildUrinal": to_int(r["남성용-어린이용소변기수"]),
        "femaleToilet": to_int(r["여성용-대변기수"]),
        "femaleDisabledToilet": to_int(r["여성용-장애인용대변기수"]),
        "femaleChildToilet": to_int(r["여성용-어린이용대변기수"]),
        "managerName": clean(r["관리기관명"]) or None,
        "phone": fmt_phone(r["전화번호"]),
        "openHours": hours,
        "safetyFacilityTarget": yes(r["안전관리시설설치대상여부"]),
        "hasBell": yes(r["비상벨설치여부"]),
        "bellLocation": clean(r["비상벨설치장소"]) or None,
        "hasCctv": yes(r["화장실입구CCTV설치유무"]),
        "hasDiaperTable": yes(r["기저귀교환대유무"]),
        "diaperTableLocation": clean(r["기저귀교환대장소"]) or None,
        "updatedAt": clean(r["최종수정시점"]) or clean(r["데이터갱신시점"]) or None,
    }
    if note:
        rec["openHoursNote"] = note
    sub = subway_info(name, rec["managerName"] or "")
    if sub:
        rec.update(sub)
    out.append(rec)

assert jung_no == 171, f"중구 행 수가 달라졌습니다: {jung_no - 1}"
if jongno_left:
    print("※ 기존 종로구 id를 찾지 못한 이름:", list(jongno_left))

out.sort(key=lambda t: int(t["id"][1:]))
with open(OUT, "w", encoding="utf-8") as f:
    f.write("[\n" + ",\n".join(json.dumps(t, ensure_ascii=False, separators=(",", ":")) for t in out) + "\n]\n")

print(f"{len(out)}건 → {OUT}")
