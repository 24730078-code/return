/* ============================================
   사용자 유형별 맞춤형 공공화장실 큐레이터 및 안심 지도
   공통 로직: 데이터 로드 · LocalStorage · 헤더/탭바 렌더링
   ============================================ */

const App = (() => {
  const APP_VERSION = "v0.8-20261207-1";   // 파일을 바꿀 때마다 HTML의 ?v= 값과 함께 올리기
  const IN_PAGES = location.pathname.includes("/pages/");
  const DATA_URL = IN_PAGES ? "../data/toilets_seoul.json" : "./data/toilets_seoul.json";   // J: 서울 전역 25개 구
  const HOME_URL = IN_PAGES ? "../index.html" : "./index.html";
  const LOGO_URL = IN_PAGES ? "../img/logo.svg" : "./img/logo.svg";   // 헤더 로고 아이콘
  const pageUrl = (name) => (IN_PAGES ? `./${name}` : `pages/${name}`);

  /* ---------- 글꼴 (Pretendard) ----------
     예전에는 css/style.css 맨 위에서 @import로 불러왔는데, @import는 글꼴 CDN 응답이 올 때까지
     화면 전체를 그리지 못하게 막아서 CDN이 느리면 새로고침했을 때 하얀 화면만 보였다.
     → 화면을 먼저 그리고, 글꼴은 여기서 따로 불러옴 (도착하면 글꼴만 바뀜) */
  (function loadFont() {
    const href = "https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard.min.css";
    if (document.querySelector(`link[href="${href}"]`)) return;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    document.head.appendChild(link);
  })();

  const FAV_KEY = "pt_favorites";   // 즐겨찾기 id 배열
  const RECENT_KEY = "pt_recent";   // 최근 본 공간 [{id, viewedAt}]

  /* ---------- 위치/거리 (GEO) ----------
     JSON에는 좌표가 없어서, 카카오 지오코더로 구한 좌표를 LocalStorage에 캐시해 둡니다.
     (js/kakao-map.js가 좌표를 저장하고, 다른 페이지는 캐시를 읽어 거리를 계산합니다) */
  const GEO_KEY = "pt_geo_v1";       // { [id]: [lat, lng] }  (좌표를 못 찾은 항목은 null)
  const ORIGIN_KEY = "pt_origin";    // 마지막으로 확인한 내 위치 {lat, lng}
  const DEFAULT_ORIGIN = { lat: 37.5665, lng: 126.9780 }; // 서울시청 (위치 권한 전 기본값)
  /* 구청 위치(대략) — 좌표 변환 순서를 '내 위치에서 가까운 구'부터 정하는 데 사용 */
  const GU_CENTER = {
    "종로구": [37.5735, 126.9790], "중구": [37.5641, 126.9979], "용산구": [37.5326, 126.9905],
    "성동구": [37.5634, 127.0369], "광진구": [37.5385, 127.0823], "동대문구": [37.5744, 127.0396],
    "중랑구": [37.6066, 127.0927], "성북구": [37.5894, 127.0167], "강북구": [37.6396, 127.0257],
    "도봉구": [37.6688, 127.0471], "노원구": [37.6542, 127.0568], "은평구": [37.6027, 126.9291],
    "서대문구": [37.5791, 126.9368], "마포구": [37.5663, 126.9019], "양천구": [37.5170, 126.8665],
    "강서구": [37.5509, 126.8495], "구로구": [37.4954, 126.8874], "금천구": [37.4569, 126.8955],
    "영등포구": [37.5264, 126.8962], "동작구": [37.5124, 126.9393], "관악구": [37.4784, 126.9516],
    "서초구": [37.4837, 127.0324], "강남구": [37.5172, 127.0473], "송파구": [37.5145, 127.1059],
    "강동구": [37.5301, 127.1238],
  };
  const GEO = (() => {
    const read = (k, fb) => { try { return JSON.parse(localStorage.getItem(k)) || fb; } catch { return fb; } };
    const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
    const getOrigin = () => read(ORIGIN_KEY, DEFAULT_ORIGIN);
    const setOrigin = (o) => write(ORIGIN_KEY, { lat: o.lat, lng: o.lng });
    function haversine(a, b) {
      const R = 6371000, rad = (d) => (d * Math.PI) / 180;
      const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
      const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
      return 2 * R * Math.asin(Math.sqrt(h));
    }
    const cache = () => read(GEO_KEY, {});
    const saveCache = (c) => write(GEO_KEY, c);
    /* 주소로 좌표를 '정말 못 찾은' 곳 { [id]: 기록 시각 } — 일주일 동안은 다시 시도하지 않음.
       (카카오 요청 제한 같은 일시적 오류는 여기에 넣지 않고 나중에 다시 시도) */
    const MISS_KEY = "pt_geo_miss_v2";
    const MISS_TTL = 7 * 86400000;
    const missCache = () => read(MISS_KEY, {});
    const saveMissCache = (c) => write(MISS_KEY, c);
    const isRecentMiss = (c, id) => !!c[id] && Date.now() - c[id] < MISS_TTL;
    /* 지하철역 위치 보정 캐시 { "망원|6호선": [lat, lng] | null }
       서울교통공사 데이터의 좌표는 역마다 하나뿐이고 실제 역에서 수백 m 벗어난 경우가 있어서
       (예: 망원역 → 망원시장 쪽), 카카오맵의 역 위치로 옮겨 씁니다 (js/kakao-map.js fixStationCoords) */
    const STATION_KEY = "pt_station_v1";
    const stationKey = (t) => `${t.station}|${t.lineName || ""}`;
    const stationCache = () => read(STATION_KEY, {});
    const saveStationCache = (c) => write(STATION_KEY, c);
    function applyStationFix(t, c) {
      const p = c[stationKey(t)];
      if (!p) return;
      if (t.dataLat === undefined) { t.dataLat = t.lat; t.dataLng = t.lng; }   // 원래 데이터 좌표는 보관
      t.lat = p[0]; t.lng = p[1];
    }
    function applyCache(list) {
      const c = cache(), s = stationCache();
      list.forEach((t) => {
        if (t.source === "api") applyStationFix(t, s);
        else if (t.lat == null && c[t.id]) { t.lat = c[t.id][0]; t.lng = c[t.id][1]; }
      });
    }
    function applyDistances(list) {
      const o = getOrigin();
      list.forEach((t) => {
        t.distanceM = t.lat != null && t.lng != null ? Math.round(haversine(o, t)) : null;
      });
    }
    /* 좌표가 아직 없는 항목의 '대략 거리' (그 구의 구청까지) — 좌표 변환 순서 정하기용 */
    function roughDistance(t, o = getOrigin()) {
      if (t.lat != null && t.lng != null) return haversine(o, t);
      const c = GU_CENTER[t.district || t.area];
      return c ? haversine(o, { lat: c[0], lng: c[1] }) : 1e9;
    }
    function locate() {
      return new Promise((resolve, reject) => {
        if (!navigator.geolocation) return reject(new Error("geolocation unsupported"));
        navigator.geolocation.getCurrentPosition(
          (p) => { const o = { lat: p.coords.latitude, lng: p.coords.longitude }; setOrigin(o); resolve(o); },
          reject,
          { enableHighAccuracy: true, timeout: 8000 }
        );
      });
    }
    return {
      getOrigin, setOrigin, haversine, cache, saveCache, applyCache, applyDistances, roughDistance, locate, DEFAULT_ORIGIN,
      stationKey, stationCache, saveStationCache, applyStationFix, missCache, saveMissCache, isRecentMiss,
    };
  })();

  /* ---------- 데이터 로드 ----------
     J: data/toilets_seoul.json(서울시 공중화장실 25개 구 전체)을 불러와 화면에서 쓰는 형태로 가공합니다.
     A: 서울시 API(지하철 역사 화장실)는 아래 normalizeApi()에서 같은 형태로 맞춥니다.
     ※ fetch()가 필요하므로 파일 더블클릭(file://)이 아니라 로컬 서버/GitHub Pages로 열어야 합니다. */
  function parseHours(raw) {
    const text = String(raw || "").trim();
    if (text === "상시") return { openTime: "00:00", closeTime: "24:00", hoursLabel: "상시 (24시간)" };
    const m = text.match(/(\d{1,2}:\d{2})\s*~\s*(\d{1,2}:\d{2})/);
    if (m) return { openTime: m[1].padStart(5, "0"), closeTime: m[2].padStart(5, "0"), hoursLabel: `${m[1]} – ${m[2]}` };
    return { openTime: "", closeTime: "", hoursLabel: text || "정보 없음" };
  }
  function normalize(r) {
    const disabledStalls = (r.maleDisabledToilet || 0) + (r.maleDisabledUrinal || 0) + (r.femaleDisabledToilet || 0);
    return {
      ...r,
      source: "json",
      area: r.district,
      address: r.roadAddress || r.lotAddress || "",
      image: "",
      disabledStalls,
      maleStalls: (r.maleToilet || 0) + (r.maleUrinal || 0) + (r.maleDisabledToilet || 0) + (r.maleDisabledUrinal || 0) + (r.maleChildToilet || 0) + (r.maleChildUrinal || 0),
      femaleStalls: (r.femaleToilet || 0) + (r.femaleDisabledToilet || 0) + (r.femaleChildToilet || 0),
      maleChild: (r.maleChildToilet || 0) + (r.maleChildUrinal || 0),
      femaleChild: r.femaleChildToilet || 0,
      hasStepFree: disabledStalls > 0,          // 장애인용 칸이 있으면 '무장애'로 분류
      hasBell: !!r.hasBell,
      hasCctv: !!r.hasCctv,
      hasDiaperTable: !!r.hasDiaperTable,
      genderSeparated: (r.maleToilet || 0) + (r.maleUrinal || 0) > 0 && (r.femaleToilet || 0) > 0,
      ...parseHours(r.openHours),
      status: "open",                            // 공공데이터 등재 = 개방. (서울시 API 항목은 'api')
      // tools/add_coords.py로 JSON에 좌표를 미리 넣어 두면 그대로 사용 (없으면 브라우저에서 주소 → 좌표 변환)
      lat: typeof r.lat === "number" ? r.lat : null,
      lng: typeof r.lng === "number" ? r.lng : null,
      distanceM: null,
    };
  }

  /* ---------- A: 서울시 열린데이터광장 '역사공중화장실정보' (tbTrfcSttnToilet) ----------
     1) 실시간 API를 먼저 시도
     2) 안 되면 data/toilets_subway.json(API와 같은 항목명, 좌표 포함)으로 대신
     3) 그것도 안 되면 A 없이, J(toilets_seoul.json)에 들어 있는 지하철역 화장실을 그대로 보여 줌 */
  const API_BASE = "http://openapi.seoul.go.kr:8088";   // 서울시 API는 http만 지원
  const API_TIMEOUT = 4000;                              // 서울시 API 응답을 기다리는 시간(ms). 넘으면 대체 JSON (화면이 오래 비어 있지 않게 7초 → 4초)
  const SUBWAY_JSON_URL = IN_PAGES ? "../data/toilets_subway.json" : "./data/toilets_subway.json";
  // A는 서울 전체 역사 화장실을 모두 사용합니다 (범위 제한 없음)
  const HIDE_SUBWAY_DUP = true;                          // A가 있으면 J의 같은 역(서울교통공사) 화장실은 숨김. false면 J도 모두 표시
  /* via: "api"(실시간) | "json"(대체 JSON) | null(A 실패)
     subwayFromJ: A를 못 불러와 J의 지하철역 화장실을 대신 보여 주는 중이면 true */
  const dataStatus = { via: null, reason: "", subwayFromJ: false };

  const num = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };
  const yes = (v) => String(v || "").trim().toUpperCase() === "Y";

  function normalizeApi(r) {
    const addr = String(r.ROAD_ADDRESS || "").trim();
    const lot = String(r.LOT_ADDRESS || "").trim();
    // 지역(구): 주소에서 '○○구'를 찾는다 (없으면 '○○시', 그래도 없으면 두 번째 단어)
    const guOf = (txt) => (txt.match(/(?:^|\s)([가-힣]+구)(?=\s|$)/) || [])[1];
    const area = guOf(addr) || guOf(lot) || (`${addr} ${lot}`.match(/(?:^|\s)([가-힣]+시)(?=\s|$)/) || [])[1] || (addr.split(" ")[1] || "");
    const station = String(r.STATION_NAME || "").trim();
    const gate = String(r.GATE_TYPE || "").trim();
    const exit = String(r.EXIT_NUMBER || "").trim();
    const disabled = num(r.MALE_DISABLED_TOILET_COUNT) + num(r.MALE_DISABLED_URINAL_COUNT) + num(r.FEMALE_DISABLED_TOILET_COUNT);
    const male = num(r.MALE_TOILET_COUNT) + num(r.MALE_URINAL_COUNT) + num(r.MALE_DISABLED_TOILET_COUNT) + num(r.MALE_DISABLED_URINAL_COUNT) + num(r.MALE_CHILD_TOILET_COUNT) + num(r.MALE_CHILD_URINAL_COUNT);
    const female = num(r.FEMALE_TOILET_COUNT) + num(r.FEMALE_DISABLED_TOILET_COUNT) + num(r.FEMALE_CHILD_TOILET_COUNT);
    const dM = yes(r.HAS_DIAPER_TABLE_MALE), dMD = yes(r.HAS_DIAPER_TABLE_MALE_DISABLED);
    const dF = yes(r.HAS_DIAPER_TABLE_FEMALE), dFD = yes(r.HAS_DIAPER_TABLE_FEMALE_DISABLED);
    const diaperParts = [(dMD || dFD) && "장애인화장실", dM && "남자화장실", dF && "여자화장실"].filter(Boolean);
    const lat = parseFloat(r.LATITUDE), lng = parseFloat(r.LONGITUDE);
    const hours = String(r.OPENING_HOURS || "").trim();
    return {
      id: "a" + String(r.SN).trim(),
      source: "api",
      name: `${station}역(${String(r.LINE_NAME || "").trim()}) ${gate}${exit ? ` · ${exit}번 출구` : ""}`.trim(),
      area, address: addr || lot, image: "",
      station, lineName: String(r.LINE_NAME || "").trim(),
      groundType: String(r.GROUND_TYPE || "").trim(), floor: String(r.FLOOR || "").trim(),
      gateType: gate, exitNumber: exit, detailLocation: String(r.DETAIL_LOCATION || "").replace(/\s+/g, " ").trim(),
      remodelingYear: String(r.REMODELING_YEAR || "").trim(),
      disabledStalls: disabled, maleStalls: male, femaleStalls: female,
      maleChild: num(r.MALE_CHILD_TOILET_COUNT) + num(r.MALE_CHILD_URINAL_COUNT),
      femaleChild: num(r.FEMALE_CHILD_TOILET_COUNT),
      hasStepFree: disabled > 0,
      hasBell: yes(r.HAS_EMERGENCY_BELL), bellLocation: null,
      hasCctv: yes(r.HAS_ENTRANCE_CCTV),
      hasDiaperTable: diaperParts.length > 0, diaperTableLocation: diaperParts.join("+") || null,
      safetyFacilityTarget: null,
      isUnisex: yes(r.IS_UNISEX), genderSeparated: !yes(r.IS_UNISEX),
      openHours: hours,
      ...parseHours(hours),
      updatedAt: String(r.DATA_DATE || "").trim(),
      status: "api",
      lat: Number.isFinite(lat) ? lat : null, lng: Number.isFinite(lng) ? lng : null, distanceM: null,
    };
  }

  async function fetchApiRows() {
    const key = (window.SEOUL_API_KEY || "").trim();
    if (!key) throw new Error("서울시 API 키가 비어 있음");
    if (location.protocol === "https:") throw new Error("https 페이지에서는 http API 호출이 브라우저에 막힘(혼합 콘텐츠)");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT);
    try {
      const res = await fetch(`${API_BASE}/${encodeURIComponent(key)}/json/tbTrfcSttnToilet/1/1000/`, { signal: ctrl.signal });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const body = await res.json();
      const root = body.tbTrfcSttnToilet;
      const code = root && root.RESULT && root.RESULT.CODE;
      if (!root || !Array.isArray(root.row) || (code && code !== "INFO-000")) throw new Error("API 응답 오류 " + (code || ""));
      return root.row;
    } finally { clearTimeout(timer); }
  }
  async function loadSubwayRows() {
    try {
      const rows = await fetchApiRows();
      dataStatus.via = "api"; dataStatus.reason = "";
      return rows;
    } catch (err) {
      console.warn("[App] 서울시 API를 쓰지 못해 대체 JSON(data/toilets_subway.json)으로 불러옵니다:", err.message || err);
      const res = await fetch(SUBWAY_JSON_URL);
      if (!res.ok) throw new Error("subway json " + res.status);
      dataStatus.via = "json"; dataStatus.reason = String(err.message || err);
      return res.json();
    }
  }

  /* J(공공화장실 JSON) 중 지하철역 화장실은 A의 자세한 정보로 대체.
     - toilets_seoul.json에는 변환할 때 붙여 둔 isSubway · subwayOperator · subwayStation이 있음
     - A는 서울교통공사(1~8호선) 데이터라서, 같은 역이라도 9호선·코레일·우이신설 화장실은 숨기지 않음 */
  function isSubwayDup(t, stations) {
    if (t.isSubway) {
      const sameOperator = !t.subwayOperator || t.subwayOperator === "서울교통공사";
      return sameOperator && !!t.subwayStation && stations.has(t.subwayStation);
    }
    // (예전 형식 JSON 대비) 이름이 '○○역(…)'으로 시작하는 것
    const m = String(t.name).match(/^(.+?)역\s*(\(|화장실|공중화장실|$)/);
    if (!m) return false;
    const st = m[1] === "DDP" ? "동대문역사문화공원" : m[1];
    return stations.has(st);
  }

  let loading = null;
  function loadToilets() {
    if (!loading) {
      loading = (async () => {
        const [j, a] = await Promise.allSettled([loadJson(), loadSubwayRows()]);
        if (j.status === "rejected" && a.status === "rejected") throw j.reason;
        const jList = j.status === "fulfilled" ? j.value : [];
        const aList = a.status === "fulfilled" ? a.value.map(normalizeApi) : [];
        if (a.status === "rejected") {
          dataStatus.via = null; dataStatus.reason = String(a.reason);
          console.warn("[App] 지하철 화장실은 J(toilets_seoul.json)에 있는 데이터로 표시합니다:", dataStatus.reason);
        }
        dataStatus.subwayFromJ = aList.length === 0 && jList.some((t) => t.isSubway);
        const stations = new Set(aList.map((t) => t.station));
        const list = jList.filter((t) => !HIDE_SUBWAY_DUP || !isSubwayDup(t, stations)).concat(aList);
        GEO.applyCache(list);
        GEO.applyDistances(list);
        // 지금 어떤 데이터로 동작 중인지 콘솔에 표시 (예전 파일이 캐시돼 있는지 확인용)
        console.info(`[Restie ${APP_VERSION}] J ${jList.length}건(${new Set(jList.map((t) => t.district)).size}개 구, ${DATA_URL}) · ` +
          `A ${aList.length}건(${dataStatus.via || "실패"}) · 화면 표시 ${list.length}건`);
        return list;
      })().catch((e) => { loading = null; throw e; });
    }
    return loading;
  }

  /* ---------- 데이터 점검 ----------
     JSON을 받으면 배열 여부 · 건수 · 필드 · id 중복 · 자료형 · 필수 필드를 Console에 [데이터 점검]으로 출력하고,
     필수 필드가 빠진 항목은 화면에서 제외합니다. (기준: README 3.2 J 필드 명세) */
  const DATA_REQUIRED = ["id", "name", "district"];                 // 필수 필드
  const DATA_TYPES = {                                               // 필드별 자료형
    id: "string", name: "string", district: "string",
    maleToilet: "number", femaleToilet: "number",
    hasBell: "boolean", hasCctv: "boolean", hasDiaperTable: "boolean",
  };
  function checkData(data, source) {
    console.group("[데이터 점검]", source);
    console.log("배열인가?", Array.isArray(data));
    if (!Array.isArray(data)) { console.groupEnd(); return []; }
    console.log("데이터 건수:", data.length);
    console.log("첫 번째 객체의 필드:", Object.keys(data[0] || {}));
    console.log("첫 번째 id와 자료형:", data[0] && data[0].id, typeof (data[0] && data[0].id));
    const warn = [], ids = new Set(), nulls = {};
    data.forEach((p) => {
      if (ids.has(p.id)) warn.push(`id 중복: ${p.id}`);
      ids.add(p.id);
      Object.entries(DATA_TYPES).forEach(([k, type]) => {
        const v = p[k];
        if (v === null || v === undefined || v === "") { nulls[k] = (nulls[k] || 0) + 1; return; }
        if (typeof v !== type) warn.push(`자료형: id ${p.id} ${k} = ${JSON.stringify(v)} (${type} 이어야 함)`);
      });
    });
    const valid = data.filter((p) => {
      const miss = DATA_REQUIRED.filter((k) => p[k] === null || p[k] === undefined || p[k] === "");
      if (miss.length) warn.push(`필수 필드 누락: id ${p.id} ${miss.join("·")} → 화면에서 제외`);
      return !miss.length;
    });
    console.log("빈 값(null) 수:", nulls);
    if (warn.length) warn.forEach((w) => console.warn(w)); else console.log("경고: 없음");
    console.log("화면에 표시할 건수:", valid.length);
    console.groupEnd();
    return valid;
  }

  async function loadJson() {
    const res = await fetch(DATA_URL);
    if (!res.ok) throw new Error("bad response");
    const data = await res.json();
    if (!Array.isArray(data) || data.length === 0) throw new Error("empty");
    return checkData(data, DATA_URL).map(normalize);
  }

  /* 출처 표시: J = 공공데이터 JSON, A = 서울시 API (지하철 역사 화장실) */
  function srcTag(t) {
    return t.source === "api"
      ? `<span class="src-tag src-a" title="서울시 API (지하철 역사 화장실)">A</span>`
      : `<span class="src-tag src-j" title="공공데이터 JSON" style="background:#E3F6EA;color:#188A45">J</span>`;
  }
  /* 남/여 아이콘 (남=파랑, 여=분홍) */
  const MALE_ICON = `<svg class="gi gi-m" viewBox="0 0 24 24" role="img" aria-label="남자"><circle cx="12" cy="2.3" r="2.25"/><rect x="7.25" y="5" width="9.5" height="3.6" rx="1.8"/><rect x="7.25" y="6" width="1.85" height="8.6" rx="0.92"/><rect x="14.9" y="6" width="1.85" height="8.6" rx="0.92"/><rect x="9.55" y="6" width="4.9" height="9" rx="0.6"/><rect x="9.55" y="12" width="2.25" height="12" rx="1.12"/><rect x="12.2" y="12" width="2.25" height="12" rx="1.12"/></svg>`;
  const FEMALE_ICON = `<svg class="gi gi-f" viewBox="0 0 24 24" role="img" aria-label="여자"><circle cx="12" cy="2.3" r="2.25"/><path d="M9.6 5h4.8c1 0 1.5.5 1.6 1.4l-.9 3 1.6 7.3H7.3l1.6-7.3-.9-3C8.1 5.5 8.6 5 9.6 5z"/><path d="M8.2 6.2 6.5 13.2M15.8 6.2l1.7 7" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" fill="none"/><rect x="9.85" y="15.5" width="1.9" height="8.5" rx="0.95"/><rect x="12.25" y="15.5" width="1.9" height="8.5" rx="0.95"/></svg>`;
  /* "남자화장실+여자화장실" 같은 위치 문구 → 아이콘 + 점 구분 */
  function placeHtml(str) {
    if (!str) return "";
    return String(str).split("+").map((p) => {
      p = p.trim();
      if (p === "남자화장실") return MALE_ICON;
      if (p === "여자화장실") return FEMALE_ICON;
      if (p === "장애인화장실") return `<span class="gi-text">장애인</span>`;
      return `<span class="gi-text">${p}</span>`;
    }).join('<span class="gi-dot">·</span>');
  }

  /* 카드에 쓰는 '지역 · 도보 N분' 문구 (좌표를 아직 모르면 지역만 표시) */
  function distLabel(t) {
    return t.distanceM == null ? `${t.area || ""}` : `${t.area || ""} · 도보 ${Math.max(1, Math.round(t.distanceM / 70))}분`;
  }

  /* ---------- 화장실 이미지 (data/toilet_images_sample.json) ----------
     장소 유형(지하철역·지하상가·공원·공공기관·기타)별 이미지 + 시설(장애인용 칸·기저귀 교환대) 이미지.
     loadImageRules()로 한 번 불러온 뒤 imagesOf(t)로 [{ src, alt }]를 받습니다. 실패하면 빈 배열. */
  const IMAGE_URL = IN_PAGES ? "../data/toilet_images_sample.json" : "./data/toilet_images_sample.json";
  let imageRules = null, imageLoading = null;
  function loadImageRules() {
    if (!imageLoading) {
      imageLoading = fetch(IMAGE_URL)
        .then((res) => { if (!res.ok) throw new Error("HTTP " + res.status); return res.json(); })
        .then((d) => (imageRules = d))
        .catch((err) => { console.warn("[App] 화장실 이미지 데이터를 불러오지 못했습니다:", err.message || err); imageRules = null; });
    }
    return imageLoading;
  }
  function placeTypeOf(t) {
    if (!imageRules) return null;
    return imageRules.placeTypes.find((p) => {
      const m = p.match || {};
      if (!m.source && !m.nameRegex) return true;                    // '기타' (마지막)
      return (m.source && t.source === m.source) || (m.nameRegex && new RegExp(m.nameRegex).test(t.name || ""));
    }) || null;
  }
  function imagesOf(t) {
    const type = placeTypeOf(t);
    if (!type) return [];
    const keys = [...type.images];
    (imageRules.facilityImages || []).forEach((f) => { if (t[f.key] && !keys.includes(f.image)) keys.push(f.image); });
    return keys.slice(0, imageRules.maxImages || 4)
      .map((k) => imageRules.images[k])
      .filter(Boolean)
      .map((img) => ({ src: (IN_PAGES ? "../" : "./") + img.src, alt: img.alt }));
  }

  /* ---------- LocalStorage ---------- */
  /* 저장값 읽기: 처음 방문(값 없음) · JSON이 깨짐 · 배열이 아닌 모양으로 바뀜 → 모두 빈 목록으로 처리.
     배열이어도 모양이 맞지 않는 항목(숫자 · null 등)은 빼고 씀 */
  function getFavorites() {
    try {
      const v = JSON.parse(localStorage.getItem(FAV_KEY));
      return Array.isArray(v) ? v.filter((id) => typeof id === "string" && id) : [];
    } catch { return []; }
  }
  function isFavorite(id) { return getFavorites().includes(id); }
  function toggleFavorite(id) {
    const favs = getFavorites();
    const idx = favs.indexOf(id);
    if (idx >= 0) favs.splice(idx, 1); else favs.push(id);
    try { localStorage.setItem(FAV_KEY, JSON.stringify(favs)); } catch {}
    return favs.includes(id);
  }
  /* 즐겨찾기 · 최근 본 화장실 전체 지우기 (마이페이지 '초기화' 버튼) */
  function clearFavorites() { try { localStorage.removeItem(FAV_KEY); } catch {} }

  function getRecent() {
    try {
      const v = JSON.parse(localStorage.getItem(RECENT_KEY));
      return Array.isArray(v)
        ? v.filter((r) => r && typeof r.id === "string" && r.id).map((r) => ({ id: r.id, viewedAt: Number(r.viewedAt) || Date.now() }))
        : [];
    } catch { return []; }
  }
  function addRecent(id) {
    let list = getRecent().filter((r) => r.id !== id);
    list.unshift({ id, viewedAt: Date.now() });
    list = list.slice(0, 20);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch {}
  }
  function clearRecent() { try { localStorage.removeItem(RECENT_KEY); } catch {} }
  function relativeTime(ts) {
    const diffMin = Math.max(1, Math.round((Date.now() - ts) / 60000));
    if (diffMin < 60) return `${diffMin}분 전 확인`;
    const diffH = Math.round(diffMin / 60);
    if (diffH < 24) return `${diffH}시간 전 확인`;
    const diffD = Math.round(diffH / 24);
    return `${diffD}일 전 확인`;
  }

  /* ---------- 표시 가공 ---------- */
  const BADGE_DEFS = [
    { key: "hasStepFree", label: "턱없음" },
    { key: "hasBell", label: "비상벨" },
    { key: "hasCctv", label: "CCTV" },
    { key: "hasDiaperTable", label: "기저귀교환대" },
  ];
  function badgesOf(t) {
    return BADGE_DEFS.filter((b) => t[b.key]).map((b) => b.label);
  }
  function isOpenNow(t) {
    return t.openTime === "00:00" && t.closeTime === "24:00";
  }

  /* ---------- 구글 시트 백엔드 (Google Apps Script 웹 앱) ----------
     js/config.js 의 window.SHEET_API_URL 이 있으면 회원·개선 제안을 구글 시트에 저장합니다.
     비어 있으면 예전처럼 이 브라우저(LocalStorage)에만 저장하는 데모 모드입니다.
     ※ POST는 Content-Type을 text/plain으로 보내야 브라우저가 사전 요청(CORS preflight)을 하지 않아 Apps Script와 통신됩니다. */
  const sheetUrl = () => String(window.SHEET_API_URL || "").trim();
  const useSheet = () => sheetUrl().length > 0;
  async function sheetCall(method, payload, timeoutMs = 20000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = method === "GET"
        ? await fetch(`${sheetUrl()}?action=${encodeURIComponent(payload)}`, { signal: ctrl.signal })
        : await fetch(sheetUrl(), { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(payload), signal: ctrl.signal });
      if (!res.ok) throw new Error("서버 응답 오류 (HTTP " + res.status + ")");
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "요청을 처리하지 못했어요");
      return data;
    } catch (err) {
      if (err.name === "AbortError") throw new Error("서버 응답이 늦어요. 잠시 뒤 다시 시도해 주세요");
      if (err instanceof TypeError) throw new Error("서버에 연결하지 못했어요. 네트워크를 확인해 주세요");
      throw err;
    } finally { clearTimeout(timer); }
  }

  /* ---------- 계정 ----------
     · 구글 시트 모드: 가입·로그인은 서버(Apps Script)가 처리. 로그인하면 받은 토큰과 사용자 정보만 이 브라우저(pt_sheet_session)에 둠
     · 데모 모드: 브라우저 LocalStorage(pt_users, pt_session)에 저장 */
  const USERS_KEY = "pt_users";
  const SESSION_KEY = "pt_session";
  const SHEET_SESSION_KEY = "pt_sheet_session";   // { token, user: { id, email, nickname, role } }
  const SheetAuth = (() => {
    const read = () => { try { return JSON.parse(localStorage.getItem(SHEET_SESSION_KEY)); } catch { return null; } };
    const save = (s) => { try { s ? localStorage.setItem(SHEET_SESSION_KEY, JSON.stringify(s)) : localStorage.removeItem(SHEET_SESSION_KEY); } catch {} };
    const token = () => (read() || {}).token || null;
    const currentUser = () => (read() || {}).user || null;
    async function signup({ nickname, email, password }) {
      try { await sheetCall("POST", { action: "signup", nickname, email, password }); return { ok: true }; }
      catch (err) { return { ok: false, error: err.message }; }
    }
    async function login({ email, password }) {
      try {
        const d = await sheetCall("POST", { action: "login", email, password });
        save({ token: d.token, user: d.user });
        return { ok: true };
      } catch (err) { return { ok: false, error: err.message }; }
    }
    function logout() {
      const t = token();
      save(null);
      if (t) sheetCall("POST", { action: "logout", token: t }).catch(() => {});   // 서버의 토큰도 지움 (기다리지 않음)
    }
    /* 서버에 내 정보를 다시 물어봄: 관리자 권한이 바뀌었거나 로그인이 만료됐을 때 맞춤 */
    async function refresh() {
      const t = token();
      if (!t) return null;
      try {
        const d = await sheetCall("POST", { action: "me", token: t });
        save({ token: t, user: d.user });
        return d.user;
      } catch (err) {
        if (/로그인이 필요/.test(err.message)) save(null);   // 만료된 토큰이면 로그아웃 상태로
        return currentUser();
      }
    }
    return { currentUser, signup, login, logout, refresh, token, remote: true };
  })();
  const LocalAuth = (() => {
    const readUsers = () => { try { return JSON.parse(localStorage.getItem(USERS_KEY)) || []; } catch { return []; } };
    const writeUsers = (u) => localStorage.setItem(USERS_KEY, JSON.stringify(u));
    const norm = (e) => String(e || "").trim().toLowerCase();
    const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    const salt = () => hex(crypto.getRandomValues(new Uint8Array(8)));
    async function hashPw(pw, s) {
      const data = new TextEncoder().encode(s + ":" + pw);
      if (window.crypto && crypto.subtle) return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
      let h = 5381; for (const b of data) h = ((h << 5) + h + b) >>> 0; // 보안 컨텍스트가 아닐 때의 임시 대체
      return "x" + h.toString(16);
    }
    function currentUser() {
      const email = localStorage.getItem(SESSION_KEY);
      const u = email && readUsers().find((x) => x.email === email);
      return u ? { id: u.email, nickname: u.nickname, email: u.email, role: null } : null;
    }
    async function signup({ nickname, email, password, confirm }) {
      nickname = String(nickname || "").trim(); email = norm(email);
      if (nickname.length < 2 || nickname.length > 12) return { ok: false, error: "닉네임은 2~12자로 입력해 주세요" };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "올바른 이메일 형식이 아닙니다" };
      if (String(password || "").length < 8) return { ok: false, error: "비밀번호는 8자 이상이어야 합니다" };
      if (password !== confirm) return { ok: false, error: "비밀번호 확인이 일치하지 않습니다" };
      const users = readUsers();
      if (users.some((u) => u.email === email)) return { ok: false, error: "이미 가입된 이메일입니다" };
      const s = salt();
      users.push({ nickname, email, salt: s, hash: await hashPw(password, s) });
      writeUsers(users);
      localStorage.setItem(SESSION_KEY, email);
      return { ok: true };
    }
    async function login({ email, password }) {
      email = norm(email);
      const u = readUsers().find((x) => x.email === email);
      if (!u || (await hashPw(String(password || ""), u.salt)) !== u.hash)
        return { ok: false, error: "이메일 또는 비밀번호가 올바르지 않습니다" };
      localStorage.setItem(SESSION_KEY, email);
      return { ok: true };
    }
    function logout() { localStorage.removeItem(SESSION_KEY); }
    return { currentUser, signup, login, logout, refresh: async () => currentUser(), token: () => null, remote: false };
  })();
  const Auth = useSheet() ? SheetAuth : LocalAuth;

  /* ---------- 개선 제안 ----------
     kind: "comfort"(불편 개선) | "info"(정보 수정)
     status: "pending"(검토 대기) | "done"(반영 완료) | "rejected"(반려)
     · 데모 모드(LocalProposals): 이 브라우저 LocalStorage(pt_proposals)에 저장
     · 구글 시트 모드(SheetProposals, 아래): Apps Script를 거쳐 구글 시트 proposals 탭에 저장 */
  const PROPOSAL_KEY = "pt_proposals";

  /* ---------- 제안 사진 ----------
     사진은 고른 그대로 보내면 몇 MB씩 되므로, 브라우저에서 긴 변 maxSide px의 JPEG로 줄인 뒤 저장합니다.
     · 구글 시트 모드: Apps Script가 구글 드라이브 'Restie 제안 사진' 폴더에 비공개로 저장하고, 시트에는 파일 ID만 적음.
       볼 때는 작성자·관리자인지 서버가 확인한 뒤 이미지 데이터를 보내 줌 (Proposals.photos)
     · 데모 모드: 이 브라우저 LocalStorage에 더 작게 줄여서 저장 (저장 공간이 약 5MB뿐이라) */
  function shrinkPhoto(dataUrl, maxSide = 1280, quality = 0.8) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff";                                  // 투명 PNG도 JPEG로 바꿀 때 검게 나오지 않게
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => resolve(null);                         // 이미지가 아니면 건너뜀
      img.src = dataUrl;
    });
  }
  async function shrinkPhotos(list, maxSide, quality) {
    const out = await Promise.all((list || []).slice(0, 3).map((d) => shrinkPhoto(d, maxSide, quality)));
    return out.filter(Boolean);
  }

  /* ---------- 시연용 샘플 제안 ----------
     data/proposals_sample.json을 처음 접속할 때 한 번만 읽어 저장소에 넣습니다 (sample: true로 표시).
     JSON의 daysAgo·reviewedDaysAgo·checkedDate는 '접속한 날 기준 며칠 전'이라 언제 열어도 최근 제안처럼 보입니다.
     지운 뒤에도 다시 생기지 않도록 SEED_KEY로 기록합니다.
     샘플을 처음 상태로 다시 넣고 싶으면 브라우저 콘솔에서 App.Proposals.resetSamples() 실행. */
  const SEED_KEY = "pt_proposals_seeded_v3";   // 샘플 JSON을 바꾸면 v4, v5…로 올리면 다음 접속 때 자동으로 새 샘플로 교체
  const SAMPLE_URL = IN_PAGES ? "../data/proposals_sample.json" : "./data/proposals_sample.json";
  const DAY = 86400000;
  const fmtDay = (ts) => new Date(ts).toISOString().slice(0, 10);
  function buildSample(s, now) {
    const createdAt = now - s.daysAgo * DAY;
    const base = {
      id: s.id, sample: true, createdAt, status: s.status, author: "샘플",
      kind: s.kind, toiletId: s.toiletId, toiletName: s.toiletName, area: s.area,
      hasPhoto: false, photoCount: 0,
    };
    if (s.facility) base.facility = s.facility;     // 어떤 시설에 대한 제안인지 (추천순 1순위 계산용)
    if (s.reviewedDaysAgo != null) base.reviewedAt = fmtDay(now - s.reviewedDaysAgo * DAY);
    if (s.review) base.memo = s.review;
    if (s.kind === "comfort") {
      return {
        ...base,
        title: `${s.toiletName} · ${s.ideas[0]}${s.ideas.length > 1 ? ` 외 ${s.ideas.length - 1}건` : ""}`,
        persona: s.persona, ideas: s.ideas,
        body: `[대상] ${s.toiletName} (${s.area})\n[이용 상황] ${s.persona}\n[개선 요청]\n${s.ideas.map((x) => "- " + x).join("\n")}\n[덧붙이는 말] ${s.text}`,
      };
    }
    const checkedDate = fmtDay(now + s.checkedDate * DAY);
    const isIssue = s.item === "청소·고장";
    return {
      ...base,
      title: `${s.toiletName} · ${s.item} ${isIssue ? "제보" : "정보 수정"}`,
      item: s.item, current: s.current, actual: s.actual, checkedDate,
      body: [!isIssue && `현재: ${s.current || "정보 없음"}`, `실제: ${s.actual}`, `확인일: ${checkedDate}`, s.memo && `설명: ${s.memo}`].filter(Boolean).join("\n"),
    };
  }

  const LocalProposals = (() => {
    const STATUS = { pending: "검토 대기", done: "반영 완료", rejected: "반려" };
    const KIND = { comfort: "불편 개선", info: "정보 수정" };
    const readRaw = () => { try { return JSON.parse(localStorage.getItem(PROPOSAL_KEY)) || []; } catch { return []; } };
    const write = (all) => { try { localStorage.setItem(PROPOSAL_KEY, JSON.stringify(all)); return true; } catch { return false; } };
    /* 샘플 넣기 (fetch가 필요해서 비동기). 실패해도 앱은 그대로 동작 */
    let seeding = null;
    function seedSamples(force) {
      if (!force && seeding) return seeding;
      seeding = (async () => {
        try {
          if (!force && localStorage.getItem(SEED_KEY)) return;
          const res = await fetch(SAMPLE_URL);
          if (!res.ok) throw new Error("HTTP " + res.status);
          const raw = await res.json();
          const now = Date.now();
          const mine = readRaw().filter((p) => !p.sample);            // 사용자가 쓴 제안은 그대로 둠
          const all = mine.concat(raw.map((s) => buildSample(s, now))).sort((a, b) => b.createdAt - a.createdAt);
          if (write(all)) localStorage.setItem(SEED_KEY, "1");
        } catch (err) {
          console.warn("[App] 샘플 개선 제안(data/proposals_sample.json)을 불러오지 못했습니다:", err.message || err);
        }
      })();
      return seeding;
    }
    /* 샘플이 저장소에 들어갈 때까지 기다릴 때 사용 (예: 추천순 계산 전) */
    const ready = () => seedSamples(false);
    const list = () => readRaw();
    /* photos: 고른 사진 dataURL 배열 (최대 3장). 이 브라우저에 작게 줄여 함께 저장 */
    async function add(p, photos = []) {
      const user = Auth.currentUser();
      const small = await shrinkPhotos(photos, 640, 0.6);
      const item = {
        id: "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        createdAt: Date.now(), status: "pending", author: user ? user.nickname : null, ...p,
        hasPhoto: small.length > 0, photoCount: small.length,
      };
      if (small.length) item.photoData = small;
      const all = list();
      all.unshift(item);
      if (write(all)) return item;
      if (!small.length) return null;
      // 저장 공간이 모자라면 사진만 빼고 저장
      delete item.photoData; item.hasPhoto = false; item.photoCount = 0;
      return write(all) ? { ...item, photoSkipped: true } : null;
    }
    /* 제안 사진 (데모 모드: 이 브라우저에 저장된 것) */
    async function photos(id) {
      const p = list().find((x) => x.id === id);
      return (p && p.photoData) || [];
    }
    function remove(id) { write(list().filter((p) => p.id !== id)); }
    /* 검토 상태·메모 변경 (관리자 모드 데모용) */
    function update(id, patch) {
      const all = list();
      const item = all.find((p) => p.id === id);
      if (!item) return null;
      Object.assign(item, patch);
      Object.keys(item).forEach((k) => item[k] === undefined && delete item[k]);
      return write(all) ? item : null;
    }
    function clear() { write([]); }
    /* 샘플 제안만 처음 상태로 다시 넣기 (사용자가 쓴 제안은 유지) */
    function resetSamples() { return seedSamples(true); }
    if (!useSheet()) seedSamples(false);   // (데모 모드) 어느 화면이든 처음 열리면 바로 샘플을 넣기 시작
    return { list, ready, add, photos, remove, update, clear, resetSamples, loadError: () => null, STATUS, KIND, remote: false };
  })();

  /* ---------- 개선 제안: 구글 시트 모드 ----------
     화면들은 list()를 바로(동기) 부르기 때문에, ready()에서 서버의 제안 목록을 한 번 받아 두고 list()는 그 사본을 돌려줌.
     add · update · remove 는 서버에 저장한 뒤 사본도 고치고, 결과를 Promise로 돌려줌 (실패하면 오류 메시지와 함께 throw). */
  const SheetProposals = (() => {
    const STATUS = LocalProposals.STATUS, KIND = LocalProposals.KIND;
    let cache = [], loading = null;
    /* loadError: 제안 목록을 받아 오다 실패했으면 그 이유 (성공하면 null)
       → 화면에서 '제안이 0건'과 '불러오지 못함'을 구분해 안내할 때 사용 (예: 개선 보드) */
    let loadError = null;
    function ready(force) {
      if (!loading || force) {
        loading = sheetCall("GET", "list")
          .then((d) => { cache = d.proposals || []; loadError = null; })
          .catch((err) => {
            loadError = String(err.message || err);
            console.warn("[App] 구글 시트에서 개선 제안을 불러오지 못했습니다:", loadError);
          });
      }
      return loading;
    }
    const list = () => cache.slice();
    /* photos: 고른 사진 dataURL 배열 (최대 3장). 줄인 뒤 base64로 보내면 서버가 구글 드라이브에 저장 */
    async function add(p, photos = []) {
      const shrunk = await shrinkPhotos(photos, 1280, 0.8);
      const body = { action: "addProposal", token: Auth.token(), proposal: { ...p, hasPhoto: shrunk.length > 0, photoCount: shrunk.length } };
      if (shrunk.length) body.photos = shrunk.map((d) => d.slice(d.indexOf(",") + 1));
      const d = await sheetCall("POST", body, shrunk.length ? 60000 : 20000);   // 사진을 드라이브에 저장하는 동안 더 기다림
      cache.unshift(d.proposal);
      return d.proposal;
    }
    /* 제안 사진: 서버가 '작성자 또는 관리자'인지 확인한 뒤 이미지 데이터를 보내 줌. 한 번 받은 것은 기억 */
    const photoCache = new Map();
    async function photos(id) {
      if (photoCache.has(id)) return photoCache.get(id);
      const d = await sheetCall("POST", { action: "getPhotos", token: Auth.token(), id }, 60000);
      const list = (d.photos || []).map((b64) => "data:image/jpeg;base64," + b64);
      photoCache.set(id, list);
      return list;
    }
    async function update(id, patch) {
      const body = {};
      Object.keys(patch).forEach((k) => (body[k] = patch[k] === undefined ? "" : patch[k]));   // undefined = 지우기
      const d = await sheetCall("POST", { action: "updateProposal", token: Auth.token(), id, patch: body });
      cache = cache.map((p) => (p.id === id ? d.proposal : p));
      return d.proposal;
    }
    async function remove(id) {
      await sheetCall("POST", { action: "removeProposal", token: Auth.token(), id });
      cache = cache.filter((p) => p.id !== id);
    }
    /* 관리자: 샘플 제안(data/proposals_sample.json)을 시트에 넣기 — 브라우저 콘솔에서 App.Proposals.seedSamplesToSheet() */
    async function seedSamplesToSheet() {
      const res = await fetch(SAMPLE_URL);
      const raw = await res.json();
      const now = Date.now();
      const d = await sheetCall("POST", { action: "seedSamples", token: Auth.token(), samples: raw.map((s) => buildSample(s, now)) });
      await ready(true);
      return d.count;
    }
    const unsupported = () => { throw new Error("구글 시트 모드에서는 지원하지 않아요"); };
    ready();   // 어느 화면이든 처음 열리면 바로 불러오기 시작
    return { list, ready, add, photos, remove, update, clear: unsupported, resetSamples: unsupported, seedSamplesToSheet, loadError: () => loadError, STATUS, KIND, remote: true };
  })();
  const Proposals = useSheet() ? SheetProposals : LocalProposals;

  /* HTML 이스케이프 (사용자 입력·데이터를 innerHTML에 넣을 때) */
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* 시연용 샘플 제안 표시 (data/proposals_sample.json에서 온 제안은 sample: true)
     개선 보드 · 마이페이지 제안 카드에 '샘플' 태그를 붙여 실제 제보와 구분 */
  const sampleTag = (p) => (p && p.sample
    ? `<span class="status-tag" title="시연용 샘플 데이터" style="background:#F4F5F6;color:#6B7673">샘플</span>`
    : "");

  /* ---------- 상단 헤더 (개선 제안 · 개선 보드 · 마이페이지 공통) ----------
     HTML의 <div class="pp-brand"></div> 안을 채웁니다.
     왼쪽: 로고 아이콘 + Restie → 누르면 지도(홈) 화면
     오른쪽: 로그아웃 상태면 '로그인' 버튼, 로그인 상태면 회원명 → 누르면 마이페이지 */
  function renderHeader(mountEl) {
    if (!mountEl) return;
    const user = Auth.currentUser();
    const right = user
      ? `<button class="hd-login hd-logout" type="button" data-logout aria-label="로그아웃 (${esc(user.nickname)}님)" title="로그아웃">
           <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4"/><path d="M21 12H10"/><path d="m17 8 4 4-4 4"/></svg>
         </button>`   // 로그아웃 아이콘 (문 + 나가는 화살표)
      : `<a class="hd-login" href="${pageUrl("login.html")}" aria-label="로그인" title="로그인">
           <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4"/><path d="M3 12h11"/><path d="m10 8 4 4-4 4"/></svg>
         </a>`;   // 로그인 아이콘 (문 + 들어가는 화살표)
    mountEl.innerHTML = `
      <a class="hd-logo" href="${HOME_URL}" aria-label="Restie 지도 화면으로 이동">
        <img src="${LOGO_URL}" alt="" width="30" height="30">
        <span>Restie</span>
      </a>
      ${right}`;
    /* 로그아웃 아이콘을 누르면: 확인 후 로그아웃 → 헤더를 로그인 아이콘으로 바꾸고,
       화면(예: 마이페이지)이 알 수 있도록 'restie:logout' 이벤트를 보냄 */
    mountEl.onclick = (e) => {
      if (!e.target.closest("[data-logout]")) return;
      if (!confirm("로그아웃할까요?")) return;
      Auth.logout();
      renderHeaders();
      window.dispatchEvent(new Event("restie:logout"));
    };
  }
  const renderHeaders = () => document.querySelectorAll(".pp-brand").forEach(renderHeader);
  /* ---------- 다른 화면 · 다른 탭에서 바뀐 개인화 상태를 지금 화면에 반영 ----------
     브라우저 '뒤로가기'로 돌아오면 예전 화면을 그대로 꺼내 보여 줘서(페이지 캐시) 저장값이 바뀌었어도 화면은 그대로였다.
     (예: 상세에서 즐겨찾기 → 뒤로가기 → 지도 목록의 별이 예전 모양)
     → 돌아왔을 때(pageshow) · 다른 탭에서 저장값이 바뀌었을 때(storage) 저장값을 다시 읽어 그림.
       · 별 버튼(.fav-toggle[data-id], 상세 헤더 별)은 여기서 바로 맞춤
       · 모아 보는 화면(마이페이지 즐겨찾기 · 최근 본 등)은 'restie:sync' 이벤트를 받아 다시 그림 */
  function syncFavoriteButtons() {
    const favs = new Set(getFavorites());
    const paint = (b, on) => { b.classList.toggle("active", on); b.textContent = on ? "★" : "☆"; };
    document.querySelectorAll(".fav-toggle[data-id]").forEach((b) => paint(b, favs.has(b.dataset.id)));
    const star = document.getElementById("fav-star");                 // 상세 헤더 별 (주소의 ?id= 화장실)
    const id = new URLSearchParams(location.search).get("id");
    if (star && !star.hidden && id) {
      const on = favs.has(id);
      paint(star, on);
      star.setAttribute("aria-pressed", on ? "true" : "false");
      star.setAttribute("aria-label", on ? "즐겨찾기에서 제거" : "즐겨찾기에 저장");
    }
  }
  function syncPersonalState() {
    renderHeaders();                                       // 로그인 상태 (다른 화면에서 로그인 · 로그아웃)
    syncFavoriteButtons();
    window.dispatchEvent(new Event("restie:sync"));
  }
  window.addEventListener("pageshow", (e) => { if (e.persisted) syncPersonalState(); });
  window.addEventListener("storage", (e) => { if (!e.key || e.key.startsWith("pt_")) syncPersonalState(); });

  /* ---------- 헤더/탭바 ---------- */
  function renderTabbar(mountEl, active) {
    renderHeaders();   // 탭바가 있는 화면은 상단 헤더도 함께 그림
    if (!mountEl) return;
    const svg = (inner) =>
      `<span class="tab-icon" aria-hidden="true"><svg viewBox="0 0 24 24">${inner}</svg></span>`;
    const ICON_MAP = svg('<path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/>');
    const ICON_DASH = svg('<rect x="3" y="12" width="4" height="9" rx="1"/><rect x="10" y="3" width="4" height="18" rx="1"/><rect x="17" y="8" width="4" height="13" rx="1"/>');
    const ICON_MY = svg('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>');
    const ICON_PROPOSE = svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>');
    mountEl.innerHTML = `
      <a class="tab${active === "home" ? " active" : ""}" href="${HOME_URL}">
        ${ICON_MAP}Restie
      </a>
      <a class="tab${active === "propose" ? " active" : ""}" href="${pageUrl("propose.html")}">
        ${ICON_PROPOSE}개선 제안
      </a>
      <a class="tab${active === "dashboard" ? " active" : ""}" href="${pageUrl("dashboard.html")}">
        ${ICON_DASH}개선 보드
      </a>
      <a class="tab${active === "my" ? " active" : ""}" href="${pageUrl("mypage.html")}">
        ${ICON_MY}마이페이지
      </a>
    `;
  }

  /* 마우스로도 좌우 드래그 스크롤 (터치는 네이티브 스크롤 사용) */
  function enableDragScroll(el) {
    if (!el) return;
    let down = false, moved = false, startX = 0, startLeft = 0;
    el.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch") return;
      down = true; moved = false; startX = e.clientX; startLeft = el.scrollLeft;
    });
    el.addEventListener("pointermove", (e) => {
      if (!down) return;
      const dx = e.clientX - startX;
      if (Math.abs(dx) > 4) moved = true;
      if (moved) el.scrollLeft = startLeft - dx;
    });
    const end = () => { down = false; };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointerleave", end);
    el.addEventListener("click", (e) => {
      if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; }
    }, true);
  }

  /* ---------- 집계(대시보드용) ---------- */
  function countBy(list, key) {
    return list.reduce((n, t) => n + (t[key] ? 1 : 0), 0);
  }
  function groupByArea(list) {
    const map = {};
    list.forEach((t) => {
      if (!t.hasStepFree) return;
      map[t.area] = (map[t.area] || 0) + 1;
    });
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }

  return {
    APP_VERSION, IN_PAGES, pageUrl, HOME_URL,
    loadToilets, distLabel, GEO, dataStatus, srcTag, placeHtml, MALE_ICON, FEMALE_ICON,
    loadImageRules, imagesOf,
    getFavorites, isFavorite, toggleFavorite, clearFavorites,
    getRecent, addRecent, clearRecent, relativeTime,
    badgesOf, isOpenNow,
    renderTabbar, renderHeader: renderHeaders, enableDragScroll,
    Auth, Proposals, esc, sampleTag,
    countBy, groupByArea,
  };
})();
