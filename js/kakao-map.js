/* ============================================
   카카오맵 연동 (index.html · detail.html) — 지도 표시와 핀만 담당
   - 화장실 데이터는 가져오지 않습니다 (데이터는 JSON / 서울시 API)
   - 좌표가 없는 JSON 항목만 주소 → 좌표 변환(지오코더) 후 LocalStorage에 캐시
   ============================================ */

const KakaoMap = (() => {
  const KEY = (window.KAKAO_JS_KEY || "").trim();
  let map, geocoder, places;
  let ready = false;
  let onSelect = () => {};
  let myHalo = null, myDot = null;   // 내 위치: 하늘색 원(핀 아래) + 파란 점(핀 위)
  const markers = new Map();    // id -> { ov, el, z }
  let selectedId = null;         // 지금 선택된(크게 보이는) 핀의 화장실 id
  let lastPinPress = 0;          // 마지막으로 핀을 누르기 시작한 시각 (지도 클릭과 구분용)

  const hasKey = () => KEY.length > 0;

  function loadSdk() {
    return new Promise((resolve, reject) => {
      if (window.kakao && kakao.maps) return kakao.maps.load(resolve);
      const s = document.createElement("script");
      s.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(KEY)}&libraries=services&autoload=false`;
      s.onload = () => kakao.maps.load(resolve);
      s.onerror = () => reject(new Error("카카오 SDK를 불러오지 못했습니다 (키·도메인 등록 확인)"));
      document.head.appendChild(s);
    });
  }

  async function init(opts) {
    if (!hasKey()) throw new Error("no key");
    onSelect = opts.onSelect || onSelect;
    await loadSdk();
    map = new kakao.maps.Map(opts.el, {
      center: new kakao.maps.LatLng(opts.center.lat, opts.center.lng),
      level: 5,
    });
    geocoder = new kakao.maps.services.Geocoder();
    places = new kakao.maps.services.Places(); // 주소 변환 실패 시 '이름'으로 위치만 찾는 용도
    kakao.maps.event.addListener(map, "click", () => {
      if (Date.now() - lastPinPress < 600) return;   // 핀을 누른 것이면 지도 클릭으로 처리하지 않음
      selectMarker(null);
      opts.onMapClick && opts.onMapClick();
    });
    // 지도를 움직이거나 확대/축소가 끝나면, 지금 보이는 영역의 핀만 다시 그림 (서울 전역 약 6천 곳)
    kakao.maps.event.addListener(map, "idle", () => showMarkers());
    ready = true;
    window.addEventListener("resize", () => map && map.relayout());
  }

  /* ---------- 주소 → 좌표 ---------- */
  const clean = (a) => (a ? String(a).replace(/\(.*?\)/g, "").split(",")[0].trim() : "");

  /* 결과: [lat, lng] (찾음) | null (결과 없음) | ERR (요청 제한·네트워크 등 일시적 오류 → 나중에 다시 시도) */
  const ERR = "error";
  function toResult(res, status) {
    const S = kakao.maps.services.Status;
    if (status === S.OK && res[0]) return [parseFloat(res[0].y), parseFloat(res[0].x)];
    return status === S.ZERO_RESULT || status === S.OK ? null : ERR;
  }
  function addressSearch(addr) {
    return new Promise((resolve) => {
      if (!addr) return resolve(null);
      geocoder.addressSearch(addr, (res, status) => resolve(toResult(res, status)));
    });
  }
  function keywordFirst(q) {
    return new Promise((resolve) => {
      places.keywordSearch(q, (res, status) => resolve(toResult(res, status)));
    });
  }
  async function geocodeOne(t) {
    const road = clean(t.roadAddress);
    const tries = [road, road.replace(/\s지하\s?(\d)/, " $1"), clean(t.lotAddress)].filter(Boolean);
    for (const addr of [...new Set(tries)]) {
      const r = await addressSearch(addr);
      if (r) return r;                           // 찾았거나 ERR이면 바로 돌려줌
    }
    // 마지막 수단: '구 + 이름'으로 키워드 검색
    return keywordFirst(`${t.district || ""} ${t.name}`);
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* 좌표가 없는 항목만 변환 (6개씩 병렬). 결과는 캐시에 저장
     - 서울 전역이라 처음 한 번은 시간이 걸리므로, 내 위치에서 가까운 구부터 변환해서 주변 핀이 먼저 뜨게 함
     - 검색하면 boost()로 검색 결과를 줄 맨 앞으로 옮겨 먼저 변환
     - 좌표를 끝내 못 찾은 항목은 null로 저장해 다음 방문 때 다시 시도하지 않음
     ※ tools/add_coords.py로 JSON에 좌표를 미리 넣어 두면 이 과정이 필요 없음 */
  const WORKERS = 4;       // 동시에 보내는 요청 수 (너무 많으면 카카오가 요청을 거절함)
  const GAP = 80;          // 요청 사이 쉬는 시간(ms)
  const MAX_TRIES = 4;     // 일시적 오류가 나면 이만큼까지 다시 시도
  let queue = [];          // 아직 변환하지 않은 항목 (앞에서부터 처리)
  function boost(list) {
    const ids = new Set(list.filter((t) => t.lat == null).map((t) => t.id));
    if (!ids.size) return;
    const front = [], rest = [];
    queue.forEach((t) => (ids.has(t.id) ? front : rest).push(t));
    queue = front.concat(rest);
  }
  async function geocodeAll(list, onProgress) {
    if (!ready) return;
    const cache = App.GEO.cache();
    const miss = App.GEO.missCache();
    const todo = list.filter((t) => {
      if (t.lat != null) return false;           // 서울시 API 항목·좌표를 미리 넣은 항목
      if (cache[t.id]) { t.lat = cache[t.id][0]; t.lng = cache[t.id][1]; return false; }
      if (App.GEO.isRecentMiss(miss, t.id)) return false;   // 최근에 주소로 정말 못 찾은 항목
      return true;                               // (예전 버전이 null로 저장한 항목도 다시 시도)
    });
    const o = App.GEO.getOrigin();
    todo.sort((a, b) => App.GEO.roughDistance(a, o) - App.GEO.roughDistance(b, o));
    queue = queue.concat(todo);
    const total = todo.length;
    let done = 0, errorStreak = 0, gaveUp = 0;
    async function worker() {
      while (queue.length) {
        const t = queue.shift();
        if (t.lat != null) continue;             // 검색 중에 먼저 변환된 경우
        const r = await geocodeOne(t);
        if (r === ERR) {                         // 일시적 오류 → 잠깐 쉬었다가 줄 뒤에서 다시
          t._geoTries = (t._geoTries || 0) + 1;
          if (t._geoTries < MAX_TRIES) queue.push(t); else gaveUp++;
          errorStreak++;
          await sleep(Math.min(8000, 500 * errorStreak));
          continue;
        }
        errorStreak = 0;
        if (r) { t.lat = r[0]; t.lng = r[1]; cache[t.id] = r; delete miss[t.id]; }
        else { miss[t.id] = Date.now(); delete cache[t.id]; }
        if (++done % 20 === 0 || done === total) {
          App.GEO.saveCache(cache);
          App.GEO.saveMissCache(miss);
          onProgress && onProgress(done, total);
        }
        await sleep(GAP);
      }
    }
    await Promise.all(Array.from({ length: WORKERS }, worker));
    App.GEO.saveCache(cache);
    App.GEO.saveMissCache(miss);
    const missing = list.filter((t) => t.lat == null && t.source !== "api").length;
    const notFound = list.filter((t) => t.lat == null && App.GEO.isRecentMiss(miss, t.id)).length;
    if (missing) {
      console.info(`[KakaoMap] 좌표 없는 화장실 ${missing}건 — 주소로 못 찾음 ${notFound}건` +
        (gaveUp ? ` · 일시적 오류 ${gaveUp}건(다음 접속 때 다시 시도)` : "") + " (목록에는 표시, 지도 핀만 없음)");
    }
  }
  /* ---------- 지하철역 화장실 위치 보정 ----------
     서울교통공사 데이터(A)는 역마다 좌표가 하나뿐이고, 실제 역에서 수백 m 벗어난 경우가 있음
     (예: 망원역 6호선 → 망원시장 쪽 약 200m). 카카오맵에서 '○○역 N호선'(지하철역 분류)을 찾아 그 위치로 옮김.
     - 데이터 좌표에서 STATION_MAX_SHIFT m 넘게 떨어진 곳이 나오면 이름이 같은 다른 역일 수 있어서 쓰지 않음
       단, 카카오가 찾은 역이 데이터 주소와 '같은 구'에 있으면 거리와 상관없이 씀
       (서울교통공사 데이터 중 좌표 자체가 다른 역 위치로 잘못 들어간 역이 있음 — 예: 홍대입구 좌표가 도림천역 부근)
     - 결과는 LocalStorage(pt_station_v1)에 저장 → 다음 방문부터는 바로 적용
       (보정하지 못해 null로 저장된 역은 다음 접속 때 다시 시도) */
  const STATION_MAX_SHIFT = 1500;
  const guOf = (txt) => (String(txt || "").match(/(?:^|\s)([가-힣]+구)(?=\s|$)/) || [])[1];
  function stationSearch(station, line) {
    return new Promise((resolve) => {
      places.keywordSearch(`${station}역 ${line}`.trim(), (res, status) => {
        if (status !== kakao.maps.services.Status.OK) return resolve(status === kakao.maps.services.Status.ZERO_RESULT ? null : ERR);
        const subway = res.filter((p) => p.category_group_code === "SW8" && p.place_name.startsWith(`${station}역`));
        const hit = subway.find((p) => line && p.place_name.includes(line)) || subway[0];
        resolve(hit ? [parseFloat(hit.y), parseFloat(hit.x), guOf(hit.address_name) || guOf(hit.road_address_name) || ""] : null);
      }, { category_group_code: "SW8" });
    });
  }
  async function fixStationCoords(list, onProgress) {
    if (!ready) return;
    const cache = App.GEO.stationCache();
    const groups = new Map();                       // "망원|6호선" → 그 역의 화장실들
    list.forEach((t) => {
      if (t.source !== "api" || !t.station) return;
      const k = App.GEO.stationKey(t);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    });
    const o = App.GEO.getOrigin();
    const todo = [...groups.keys()].filter((k) => !(k in cache) || cache[k] === null)
      .sort((a, b) => App.GEO.roughDistance(groups.get(a)[0], o) - App.GEO.roughDistance(groups.get(b)[0], o));
    let done = 0;
    async function worker() {
      while (todo.length) {
        const k = todo.shift();
        const ts = groups.get(k);
        const base = ts[0].dataLat !== undefined ? { lat: ts[0].dataLat, lng: ts[0].dataLng } : ts[0];
        const p = await stationSearch(ts[0].station, ts[0].lineName);
        if (p === ERR) { await sleep(1000); continue; }   // 일시적 오류 → 저장하지 않고 다음 접속 때 다시
        const sameGu = !!(p && p[2] && p[2] === ts[0].area);   // 카카오가 찾은 역이 데이터 주소와 같은 구
        const ok = p && (base.lat == null || sameGu || App.GEO.haversine(base, { lat: p[0], lng: p[1] }) <= STATION_MAX_SHIFT);
        cache[k] = ok ? [p[0], p[1]] : null;
        if (ok) ts.forEach((t) => {
          App.GEO.applyStationFix(t, cache);
          const m = markers.get(t.id);                // 이미 그려진 핀은 새 위치로 옮김
          if (m) m.ov.setPosition(new kakao.maps.LatLng(t.lat, t.lng));
        });
        if (++done % 20 === 0 || !todo.length) {
          App.GEO.saveStationCache(cache);
          onProgress && onProgress();
        }
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker));
    App.GEO.saveStationCache(cache);
  }

  /* 한 곳만 바로 변환 (검색 결과에 좌표가 하나도 없을 때 지도를 옮기려고) */
  async function locateOne(t) {
    if (!ready || t.lat != null) return t.lat != null;
    const r = await geocodeOne(t);
    if (!r || r === ERR) return false;
    t.lat = r[0]; t.lng = r[1];
    const cache = App.GEO.cache(); cache[t.id] = r; App.GEO.saveCache(cache);
    return true;
  }
  /* 장소 검색 (예: '홍대입구', '서울숲') → {lat, lng, name} | null. 서울 안의 결과만 */
  function searchPlace(q) {
    return new Promise((resolve) => {
      if (!ready || !q) return resolve(null);
      places.keywordSearch(q, (res, status) => {
        if (status !== kakao.maps.services.Status.OK) return resolve(null);
        const hit = res.find((p) => String(p.address_name || p.road_address_name || "").startsWith("서울")) || null;
        resolve(hit ? { lat: parseFloat(hit.y), lng: parseFloat(hit.x), name: hit.place_name } : null);
      });
    });
  }
  /* 시/구/동 같은 지역명은 주소 검색이 더 정확함 (예: '망원동', '강남구') */
  function searchArea(q) {
    return new Promise((resolve) => {
      if (!ready || !q) return resolve(null);
      geocoder.addressSearch(q.startsWith("서울") ? q : `서울 ${q}`, (res, status) => {
        resolve(status === kakao.maps.services.Status.OK && res[0] ? { lat: parseFloat(res[0].y), lng: parseFloat(res[0].x), name: q } : null);
      });
    });
  }

  /* ---------- 핀 ----------
     모양: 물방울(지도 핀) + 가운데 뚫린 원. 색: J(공공데이터) 초록 · A(서울시 API) 노랑.
     스타일을 여기서 직접 지정해 style.css의 예전 .map-pin 규칙(회전·테두리)과 섞이지 않게 했다. */
  const PIN_COLORS = {
    open: "#22B75E",     // J 공공데이터 — 초록
    api: "#FFB400",      // A 서울시 API — 노랑
    unknown: "#9AA3A0",  // 예비
    broken: "#B3463C",   // 예비
  };
  const PIN_SIZE = 30;
  const PIN_PATH = "M15 28.5L7.53 21.57A11 11 0 1 1 22.47 21.57Z";
  /* 가운데 원은 구멍(투명)이 아니라 흰색으로 채운다.
     같은 좌표에 화장실이 여러 곳이면 핀이 겹쳐 있어서, 구멍이면 아래 핀 색이 비쳐 원이 메워져 보였다. */
  const PIN_DOT = `<circle cx="15" cy="13.5" r="2.6" fill="#fff"/>`;

  function makeMarker(t) {
    const status = t.status || "open";
    const el = document.createElement("div");
    el.className = `map-marker status-${status}`;
    el.title = t.name;
    el.style.cssText = `width:${PIN_SIZE}px;height:${PIN_SIZE}px;cursor:pointer;line-height:0;` +
      `transform-origin:50% ${(28.5 / 30) * 100}%;transition:transform .15s ease`;   // 커질 때 핀 끝이 제자리에 머물도록
    el.innerHTML =
      `<svg width="${PIN_SIZE}" height="${PIN_SIZE}" viewBox="0 0 30 30" aria-hidden="true">` +
      `<path fill="${PIN_COLORS[status] || PIN_COLORS.open}" d="${PIN_PATH}"/>${PIN_DOT}</svg>`;
    /* 핀을 누르면 카카오 지도 자체의 '지도 클릭'도 함께 일어나 선택이 풀려 버렸다 (그래서 두 번째 누름이 안 먹힘).
       누르기 시작할 때 지도 이벤트를 막고, 그 순간 이미 커져 있던 핀인지 기억해 둔다. */
    let pressWasSelected = false;
    const onPress = () => {
      pressWasSelected = selectedId === t.id;
      lastPinPress = Date.now();
      if (window.kakao && kakao.maps.event.preventMap) kakao.maps.event.preventMap();
    };
    el.addEventListener("mousedown", onPress);
    el.addEventListener("touchstart", onPress, { passive: true });
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const wasSelected = pressWasSelected || selectedId === t.id;
      pressWasSelected = false;
      selectMarker(t.id);
      onSelect(t, wasSelected);
    });
    const ov = new kakao.maps.CustomOverlay({
      position: new kakao.maps.LatLng(t.lat, t.lng),
      content: el,
      xAnchor: 0.5, yAnchor: 28.5 / 30,   // 핀 끝(뾰족한 부분)이 정확한 좌표를 가리키도록
      zIndex: t.source === "api" ? 2 : 1,
    });
    return { ov, el, z: t.source === "api" ? 2 : 1 };
  }

  /* 선택한 핀만 크게 (다른 핀 위로 올라오게). id 가 null 이면 선택 해제 */
  const SELECTED_SCALE = 1.4;   // ← 선택했을 때 크기 배율 (1.4 = 1.4배)
  function selectMarker(id) {
    if (selectedId && markers.has(selectedId)) {
      const prev = markers.get(selectedId);
      prev.el.style.transform = "";
      prev.ov.setZIndex(prev.z);
    }
    selectedId = id;
    if (id && markers.has(id)) {
      const cur = markers.get(id);
      cur.el.style.transform = `scale(${SELECTED_SCALE})`;
      cur.ov.setZIndex(10);
    }
  }
  /* list에 들어 있는(필터 통과한) 항목 중 '지금 보이는 지도 영역(+여유)'의 핀만 보이게 한다.
     서울 전역 약 6천 곳을 한 번에 올리면 지도가 느려지고 핀이 겹쳐 알아볼 수 없어서,
     화면 안 핀이 MAX_PINS개를 넘으면 화면을 작은 칸(약 CELL px)으로 나눠 칸마다 1개씩만 그림
     → 줌아웃하면 서울 전역에 고르게 보이고, 확대할수록 모든 핀이 나타남.
     list를 생략하면 마지막으로 받은 목록으로 다시 그림 (지도 이동·확대/축소 시) */
  const MAX_PINS = 400;
  const CELL = 30;
  let lastList = [];
  function showMarkers(list) {
    if (list) lastList = list;
    if (!ready) return;
    const b = map.getBounds();
    const sw = b.getSouthWest(), ne = b.getNorthEast();
    const spanLat = ne.getLat() - sw.getLat(), spanLng = ne.getLng() - sw.getLng();
    const padLat = spanLat * 0.3, padLng = spanLng * 0.3;
    const minLat = sw.getLat() - padLat, maxLat = ne.getLat() + padLat;
    const minLng = sw.getLng() - padLng, maxLng = ne.getLng() + padLng;
    let inView = lastList.filter((t) => t.lat != null && t.lng != null &&
      t.lat >= minLat && t.lat <= maxLat && t.lng >= minLng && t.lng <= maxLng);
    if (inView.length > MAX_PINS) {
      const node = map.getNode();
      const cellLat = spanLat / Math.max(1, (node.clientHeight || 640) / CELL);
      const cellLng = spanLng / Math.max(1, (node.clientWidth || 360) / CELL);
      const sel = selectedId && inView.find((t) => t.id === selectedId);
      const taken = new Set(), picked = sel ? [sel] : [];
      if (sel) taken.add(`${Math.floor(sel.lat / cellLat)},${Math.floor(sel.lng / cellLng)}`);
      for (const t of inView) {
        const key = `${Math.floor(t.lat / cellLat)},${Math.floor(t.lng / cellLng)}`;
        if (taken.has(key)) continue;
        taken.add(key);
        picked.push(t);
      }
      inView = picked;
    }
    const visible = new Set();
    inView.forEach((t) => {
      visible.add(t.id);
      let m = markers.get(t.id);
      if (!m) { m = makeMarker(t); markers.set(t.id, m); if (t.id === selectedId) selectMarker(t.id); }
      if (!m.shown) { m.ov.setMap(map); m.shown = true; }
    });
    markers.forEach((m, id) => { if (!visible.has(id) && m.shown) { m.ov.setMap(null); m.shown = false; } });
  }

  /* ---------- 내 위치 ----------
     디자인: 흰 테두리의 파란 점(#50B0F9) + 가운데가 진하고 바깥으로 갈수록 옅어지는 하늘색 원.
     스타일을 여기서 직접 지정해 style.css의 다른 규칙(.loc-dot 등)과 섞이지 않게 했다. */
  const MY_HALO_STYLE = [
    "width:78px", "height:78px", "border-radius:50%", "pointer-events:none",
    "background:radial-gradient(circle," +
      "rgba(80,176,249,.50) 0%," +
      "rgba(80,176,249,.47) 28%," +
      "rgba(80,176,249,.39) 47%," +
      "rgba(80,176,249,.24) 70%," +
      "rgba(80,176,249,.15) 85%," +
      "rgba(80,176,249,.08) 95%," +
      "rgba(80,176,249,0) 100%)",
  ].join(";");
  const MY_DOT_STYLE = [
    "box-sizing:border-box", "width:20px", "height:20px", "border-radius:50%",
    "background:#50B0F9", "border:3px solid #fff",
    "box-shadow:0 1px 3px rgba(0,0,0,.18)", "pointer-events:none",
  ].join(";");

  function setMyPos(o, opts = {}) {
    if (!ready) return;
    const pos = new kakao.maps.LatLng(o.lat, o.lng);
    if (!myDot) {
      const make = (cls, style) => {
        const el = document.createElement("div");
        el.className = cls;
        el.style.cssText = style;
        return el;
      };
      // 원은 화장실 핀 아래(zIndex 0)에 깔아 핀 클릭을 막지 않고, 점은 핀 위(zIndex 3)에 둔다
      myHalo = new kakao.maps.CustomOverlay({ position: pos, content: make("my-loc-halo", MY_HALO_STYLE), xAnchor: 0.5, yAnchor: 0.5, zIndex: 0 });
      myDot = new kakao.maps.CustomOverlay({ position: pos, content: make("my-loc-dot", MY_DOT_STYLE), xAnchor: 0.5, yAnchor: 0.5, zIndex: 3 });
      myHalo.setMap(map);
      myDot.setMap(map);
    } else {
      myHalo.setPosition(pos);
      myDot.setPosition(pos);
    }
    if (opts.center !== false) map.setCenter(pos);
  }

  /* 지도 위쪽 visibleH 픽셀만 보일 때(아래는 목록 시트가 덮음), 그 보이는 영역의 가운데에 o가 오도록 이동.
     visibleH를 생략하면 지도 전체의 가운데로 이동. smooth=false면 애니메이션 없이 바로 이동 */
  function centerInView(o, visibleH, smooth = true) {
    if (!ready || !o) return;
    const pos = new kakao.maps.LatLng(o.lat, o.lng);
    const node = map.getNode();
    const W = node.clientWidth, H = node.clientHeight;
    const vh = visibleH && visibleH > 0 && visibleH < H ? visibleH : H;
    const proj = map.getProjection();
    const p = proj.containerPointFromCoords(pos);              // 지금 화면에서 o가 있는 위치
    // o가 (W/2, vh/2)에 오려면, 지금 화면에서 (p.x, p.y + (H - vh)/2) 지점이 새 중심이 되면 된다
    const center = proj.coordsFromContainerPoint(new kakao.maps.Point(p.x, p.y + (H - vh) / 2));
    if (smooth) map.panTo(center); else map.setCenter(center);
  }

  function panTo(t) {
    if (ready && t.lat != null) map.panTo(new kakao.maps.LatLng(t.lat, t.lng));
  }
  /* list가 모두 보이게 지도 범위를 맞춤. bottom: 아래를 덮는 목록 시트 높이(px) */
  function fitTo(list, opts = {}) {
    if (!ready) return false;
    const pts = list.filter((t) => t.lat != null);
    if (!pts.length) return false;
    if (pts.length === 1) {                      // 한 곳이면 적당히 확대해서 가운데로
      map.setLevel(3);
      centerInView(pts[0], opts.bottom ? map.getNode().clientHeight - opts.bottom : 0, false);
      return true;
    }
    const b = new kakao.maps.LatLngBounds();
    pts.forEach((t) => b.extend(new kakao.maps.LatLng(t.lat, t.lng)));
    map.setBounds(b, 140, 40, (opts.bottom || 0) + 60, 40);
    return true;
  }
  /* 한 지점으로 이동 (검색한 장소 등) */
  function moveTo(o, level, visibleH) {
    if (!ready || !o) return;
    if (level) map.setLevel(level);
    centerInView(o, visibleH, false);
  }

  /* 상세 페이지용: 화장실 한 곳을 크게 확대해서 보여 준다 */
  async function showOne(el, t) {
    await init({ el, center: t.lat != null ? { lat: t.lat, lng: t.lng } : App.GEO.getOrigin() });
    map.setLevel(2);                         // 숫자가 작을수록 확대 (1~14)
    map.setDraggable(false);
    map.setZoomable(false);
    if (t.lat == null) await geocodeAll([t]);   // 좌표가 아직 없으면 주소로 변환
    if (t.lat == null) return false;
    map.setCenter(new kakao.maps.LatLng(t.lat, t.lng));
    showMarkers([t]);
    return true;
  }

  /* 로드뷰: el 안에 가장 가까운 거리뷰를 띄운다. 근처(100m)에 로드뷰가 없으면 null.
     el은 화면에 보이는(크기가 있는) 상태여야 한다. */
  function openRoadview(el, t) {
    return new Promise((resolve) => {
      if (!ready || t.lat == null || t.lng == null) return resolve(null);
      const client = new kakao.maps.RoadviewClient();
      const pos = new kakao.maps.LatLng(t.lat, t.lng);
      client.getNearestPanoId(pos, 100, (panoId) => {
        if (panoId == null) return resolve(null);
        el.innerHTML = "";
        const rv = new kakao.maps.Roadview(el);
        rv.setPanoId(panoId, pos);
        resolve(rv);
      });
    });
  }

  /* 메인 지도: 특정 화장실이 가운데에 오도록 이동 (상세 → 메인 이동 시 위치 유지) */
  function focusOn(t, level) {
    if (!ready || t.lat == null || t.lng == null) return false;
    map.setLevel(level || 3);
    map.setCenter(new kakao.maps.LatLng(t.lat, t.lng));
    selectMarker(t.id);   // 상세 → 지도로 돌아왔을 때도 그 화장실 핀을 크게
    return true;
  }

  return {
    selectMarker, hasKey, init, showOne, openRoadview, focusOn, geocodeAll, boost, locateOne, fixStationCoords,
    searchPlace, searchArea, showMarkers, setMyPos, centerInView, panTo, fitTo, moveTo, isReady: () => ready,
  };
})();
