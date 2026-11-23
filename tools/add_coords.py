"""data/toilets_seoul.json 에 좌표(lat, lng)를 미리 넣는 스크립트 (카카오 로컬 REST API)

왜 필요한가요?
  CSV에는 좌표가 없어서, 지금은 브라우저가 접속할 때마다 주소 5천여 개를 하나씩 좌표로 바꿉니다.
  (처음 접속하면 몇 분 걸리고, 그동안 먼 구는 지도에 핀이 안 보임)
  이 스크립트로 한 번만 변환해 JSON에 넣어 두면 모든 핀이 바로 뜹니다.

준비
  1) https://developers.kakao.com → 내 애플리케이션 → 앱 키 → 'REST API 키' 복사
     (지도에 쓰는 JavaScript 키와 다른 키입니다)
  2) 앱 설정 → 제품 설정 → 카카오맵(로컬) 사용 설정이 켜져 있는지 확인

사용법 (restie 폴더에서)
  python3 tools/add_coords.py <REST_API_키>
  # 또는  KAKAO_REST_KEY=키 python3 tools/add_coords.py

  - 중간에 멈춰도 다시 실행하면 이어서 합니다 (tools/geocode_cache.json에 저장)
  - 약 5,600건 · 10~20분 정도 걸립니다 (하루 무료 한도 안)
  - ※ REST API 키는 config.js나 GitHub에 올리지 마세요. 이 명령에서만 씁니다.
"""
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data", "toilets_seoul.json")
CACHE = os.path.join(ROOT, "tools", "geocode_cache.json")

key = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get("KAKAO_REST_KEY", "")).strip()
if not key:
    sys.exit("REST API 키를 넣어 주세요:  python3 tools/add_coords.py <REST_API_키>")


def call(path, query):
    url = f"https://dapi.kakao.com/v2/local/search/{path}.json?" + urllib.parse.urlencode({"query": query, "size": 1})
    req = urllib.request.Request(url, headers={"Authorization": f"KakaoAK {key}"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                docs = json.load(res).get("documents") or []
                if not docs:
                    return None
                return [round(float(docs[0]["y"]), 6), round(float(docs[0]["x"]), 6)]
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                sys.exit(f"키 오류({e.code}): REST API 키와 카카오맵 사용 설정을 확인해 주세요.")
            if e.code == 429:                     # 너무 빠름 → 잠깐 쉬기
                time.sleep(2 + attempt * 3)
                continue
            return None
        except Exception:
            time.sleep(1 + attempt)
    return None


def clean(a):
    return re.sub(r"\(.*?\)", "", a or "").split(",")[0].strip()


def geocode(t):
    road = clean(t.get("roadAddress"))
    tries = [road, re.sub(r"\s지하\s?(\d)", r" \1", road), clean(t.get("lotAddress"))]
    for addr in dict.fromkeys(a for a in tries if a):     # 중복 제거, 순서 유지
        r = call("address", addr)
        if r:
            return r
        time.sleep(0.03)
    return call("keyword", f"{t.get('district', '')} {t.get('name', '')}")   # 마지막 수단: 구 + 이름


data = json.load(open(DATA, encoding="utf-8"))
cache = json.load(open(CACHE, encoding="utf-8")) if os.path.exists(CACHE) else {}

todo = [t for t in data if t["id"] not in cache and not isinstance(t.get("lat"), (int, float))]
print(f"전체 {len(data)}건 · 변환할 것 {len(todo)}건 (이미 저장된 것 {len(cache)}건)")
for n, t in enumerate(todo, 1):
    cache[t["id"]] = geocode(t)
    if n % 250 == 0 or n == len(todo):
        json.dump(cache, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False)
        print(f"  {n}/{len(todo)}")
    time.sleep(0.03)

ok = 0
for t in data:
    r = cache.get(t["id"])
    if r:
        t["lat"], t["lng"] = r
        ok += 1
with open(DATA, "w", encoding="utf-8") as f:
    f.write("[\n" + ",\n".join(json.dumps(t, ensure_ascii=False, separators=(",", ":")) for t in data) + "\n]\n")
print(f"완료: 좌표 {ok}건 저장 · 못 찾은 곳 {len(data) - ok}건 (목록에는 나오고 지도 핀만 없음)")
print("→ 브라우저 좌표 캐시를 비우려면 개발자도구 콘솔에서 localStorage.removeItem('pt_geo_v1')")
