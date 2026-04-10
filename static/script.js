let map;
let selectedLocker = null;

let isReserved = false;
let isPaid = false;
let isOpened = false;

let countdown = 600;
let countdownTimer = null;
let reservedSize = null;
const reserveMaxSeconds = 1200;

function formatNumber(num) {
    return Number(num || 0).toLocaleString("ko-KR");
}

function formatTime(seconds) {
    const min = String(Math.floor(seconds / 60)).padStart(2, "0");
    const sec = String(seconds % 60).padStart(2, "0");
    return `${min}:${sec}`;
}

function getEl(id) {
    return document.getElementById(id);
}

function setText(id, text) {
    const el = getEl(id);
    if (el) el.innerText = text;
}

function setHTML(id, html) {
    const el = getEl(id);
    if (el) el.innerHTML = html;
}

function showEl(id) {
    const el = getEl(id);
    if (el) el.classList.remove("hidden");
}

function hideEl(id) {
    const el = getEl(id);
    if (el) el.classList.add("hidden");
}

function sizeToKorean(size) {
    if (size === "small") return "소형";
    if (size === "medium") return "중형";
    if (size === "large") return "대형";
    return "";
}

function getAvailableBySize(locker, size) {
    if (!locker) return 0;
    if (size === "small") return Number(locker.small_available || 0);
    if (size === "medium") return Number(locker.medium_available || 0);
    if (size === "large") return Number(locker.large_available || 0);
    return 0;
}

function calculatePrice() {
    const timeSelect = getEl("timeSelect");
    const sizeSelect = getEl("sizeSelect");
    const priceText = getEl("price-text");

    if (!timeSelect || !sizeSelect || !priceText) return 0;

    const time = parseInt(timeSelect.value || "1");
    const size = sizeSelect.value || "small";

    let basePrice = 1000 * time;
    let extra = 0;

    if (size === "medium") extra = 500;
    if (size === "large") extra = 1000;

    const total = basePrice + extra;
    priceText.innerText = `${formatNumber(total)}원`;
    return total;
}

function updateButtons() {
    const reserveBtn = getEl("reserve-btn");
    const extendBtn = getEl("extend-btn");
    const cancelReserveBtn = getEl("cancel-reserve-btn");
    const payBtn = getEl("pay-btn");
    const openBtn = getEl("open-btn");
    const closeBtn = getEl("close-btn");

    if (reserveBtn) reserveBtn.disabled = !selectedLocker || isReserved;
    if (extendBtn) extendBtn.disabled = !isReserved || countdown >= reserveMaxSeconds;
    if (cancelReserveBtn) cancelReserveBtn.disabled = !isReserved;

    if (payBtn) payBtn.disabled = !selectedLocker || isPaid;
    if (openBtn) openBtn.disabled = !selectedLocker || !isPaid || isOpened;
    if (closeBtn) closeBtn.disabled = !selectedLocker || !isOpened;
}

function resetReserveOnly() {
    isReserved = false;
    countdown = 600;
    reservedSize = null;

    clearInterval(countdownTimer);
    countdownTimer = null;

    if (selectedLocker) {
        setText("reserve-status", "선택된 보관함이 있습니다. 크기를 고른 뒤 예약할 수 있습니다.");
    } else {
        setText("reserve-status", "아직 예약된 보관함이 없습니다.");
    }

    hideEl("countdown-box");
    setText("countdown-text", "10:00");
    updateButtons();
}

function resetPaymentOnly() {
    isPaid = false;
    isOpened = false;
    setText("usage-status", "현재 상태: 대기");
}

function startCountdown() {
    showEl("countdown-box");
    setText("countdown-text", formatTime(countdown));

    clearInterval(countdownTimer);

    countdownTimer = setInterval(() => {
        countdown -= 1;
        setText("countdown-text", formatTime(countdown));

        if (countdown <= 0) {
            clearInterval(countdownTimer);
            countdownTimer = null;
            isReserved = false;
            reservedSize = null;
            setText("reserve-status", "예약 시간이 만료되어 자동 해제되었습니다.");
            hideEl("countdown-box");
            updateButtons();
        }
    }, 1000);
}

function reserveLocker() {
    if (!selectedLocker) {
        alert("먼저 지도에서 보관함을 선택해주세요.");
        return;
    }

    const reserveSizeSelect = getEl("reserveSizeSelect");
    const size = reserveSizeSelect ? reserveSizeSelect.value : "small";
    const available = getAvailableBySize(selectedLocker, size);

    if (available <= 0) {
        alert("선택한 크기의 빈 보관함이 없어 예약할 수 없습니다.");
        return;
    }

    isReserved = true;
    countdown = 600;
    reservedSize = size;

    setHTML(
        "reserve-status",
        `<strong>${selectedLocker.name}</strong>의 <strong>${sizeToKorean(size)}</strong> 보관함 예약이 완료되었습니다. 현재 예약 시간은 10분이며 최대 20분까지만 가능합니다.`
    );

    startCountdown();
    updateButtons();
}

function extendReservation() {
    if (!isReserved) {
        alert("현재 예약된 보관함이 없습니다.");
        return;
    }

    if (countdown >= reserveMaxSeconds) {
        alert("예약은 최대 20분까지만 가능합니다.");
        return;
    }

    countdown += 600;
    if (countdown > reserveMaxSeconds) countdown = reserveMaxSeconds;

    setHTML(
        "reserve-status",
        `<strong>${selectedLocker.name}</strong>의 <strong>${sizeToKorean(reservedSize)}</strong> 예약이 연장되었습니다. 현재 최대 ${Math.floor(countdown / 60)}분까지 유지됩니다.`
    );

    setText("countdown-text", formatTime(countdown));
    updateButtons();
}

function cancelReservation() {
    if (!isReserved) {
        alert("취소할 예약이 없습니다.");
        return;
    }

    clearInterval(countdownTimer);
    countdownTimer = null;

    isReserved = false;
    reservedSize = null;
    countdown = 600;

    setText("reserve-status", "예약이 취소되었습니다.");
    hideEl("countdown-box");
    setText("countdown-text", "10:00");
    updateButtons();
}

function payLocker() {
    if (!selectedLocker) {
        alert("먼저 지도에서 보관함을 선택해주세요.");
        return;
    }

    const total = calculatePrice();
    isPaid = true;

    setText("usage-status", `현재 상태: 사전정산 완료 (${formatNumber(total)}원)`);
    updateButtons();
}

function openLocker() {
    if (!selectedLocker || !isPaid) {
        alert("먼저 사전정산을 진행해주세요.");
        return;
    }

    isOpened = true;
    setText("usage-status", "현재 상태: 원격 열기 완료");
    updateButtons();
}

function closeLocker() {
    if (!selectedLocker || !isOpened) {
        alert("현재 열려 있는 보관함이 없습니다.");
        return;
    }

    isOpened = false;
    isPaid = false;

    setText("usage-status", "현재 상태: 사용 종료 및 닫힘");
    updateButtons();
}

function renderLockerDetail(locker) {
    selectedLocker = locker;
    resetReserveOnly();
    resetPaymentOnly();

    const reservableClass = locker.reservable ? "status-yes" : "status-no";
    const reservableText = locker.reservable ? "이용 가능" : "이용 불가";

    setHTML("locker-detail", `
        <div class="detail-title">${locker.name || "보관함"}</div>
        <div class="detail-sub">
            ${locker.detail_location || "상세 위치 정보 없음"}<br>
            ${locker.road_address || ""}
        </div>

        <div class="info-box">
            <strong>지역</strong><br>
            ${locker.region_name || "정보 없음"}
        </div>

        <div class="info-grid">
            <div class="stat">
                <div class="label">전체 보관함 수</div>
                <div class="value">${locker.total_count || 0}개</div>
            </div>
            <div class="stat">
                <div class="label">현재 사용 가능 수</div>
                <div class="value">${locker.available_count || 0}개</div>
            </div>
        </div>

        <div class="info-box">
            <strong>크기별 사용 가능 수</strong><br>
            대형 ${locker.large_available || 0}개 / 중형 ${locker.medium_available || 0}개 / 소형 ${locker.small_available || 0}개
        </div>

        <div class="info-box">
            <strong>이용 가능 여부</strong><br>
            <span class="${reservableClass}">${reservableText}</span>
        </div>

        <div class="info-box">
            <strong>예약 안내</strong><br>
            소형, 중형, 대형 중 원하는 크기를 선택하여 예약할 수 있습니다.
        </div>

        <div class="info-box">
            <strong>정산 안내</strong><br>
            물건을 찾기 전 사전정산 기능을 통해 이용 요금을 먼저 정산할 수 있습니다.
        </div>

        <div class="info-box">
            <strong>제어 방식</strong><br>
            ${locker.control_type || "정보 없음"}
        </div>
    `);

    calculatePrice();
    updateButtons();
}

function createMarkerImage(availableCount) {
    const count = Number(availableCount || 0);
    const color = count > 0 ? "#2563eb" : "#dc2626";

    const svg = `
        <svg xmlns="http://www.w3.org/2000/svg" width="36" height="48" viewBox="0 0 36 48">
            <path d="M18 0C8.1 0 0 8.1 0 18c0 12.5 18 30 18 30s18-17.5 18-30C36 8.1 27.9 0 18 0z" fill="${color}"/>
            <circle cx="18" cy="18" r="8" fill="white"/>
        </svg>
    `;
    return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
}

function initMap() {
    const mapContainer = getEl("map");
    if (!mapContainer) return;

    map = new kakao.maps.Map(mapContainer, {
        center: new kakao.maps.LatLng(36.35, 127.77),
        level: 13
    });

    fetch("/api/map-lockers")
        .then(response => response.json())
        .then(data => {
            if (!Array.isArray(data)) {
                setHTML("locker-detail", `<p>데이터 형식이 올바르지 않습니다.</p>`);
                console.error(data);
                return;
            }

            if (data.length === 0) {
                setHTML("locker-detail", `<p>표시할 보관함 데이터가 없습니다.</p>`);
                return;
            }

            console.log("받아온 보관함 개수:", data.length);
            console.log("샘플 데이터:", data.slice(0, 5));

            data.forEach(locker => {
                if (!locker.lat || !locker.lng) return;

                const position = new kakao.maps.LatLng(locker.lat, locker.lng);

                const markerImage = new kakao.maps.MarkerImage(
                    createMarkerImage(locker.available_count),
                    new kakao.maps.Size(36, 48)
                );

                const marker = new kakao.maps.Marker({
                    map: map,
                    position: position,
                    title: locker.name || "보관함",
                    image: markerImage
                });

                const infoWindow = new kakao.maps.InfoWindow({
                    content: `
                        <div style="padding:10px;min-width:220px;font-size:13px;line-height:1.5;">
                            <strong>${locker.name || "보관함"}</strong><br>
                            지역: ${locker.region_name || "정보 없음"}<br>
                            사용 가능: ${locker.available_count || 0}개 / 전체: ${locker.total_count || 0}개<br>
                            ${locker.reservable
                                ? '<span style="color:#059669;font-weight:bold;">이용 가능</span>'
                                : '<span style="color:#dc2626;font-weight:bold;">이용 불가</span>'}
                        </div>
                    `
                });

                kakao.maps.event.addListener(marker, "mouseover", function () {
                    infoWindow.open(map, marker);
                });

                kakao.maps.event.addListener(marker, "mouseout", function () {
                    infoWindow.close();
                });

                kakao.maps.event.addListener(marker, "click", function () {
                    renderLockerDetail(locker);
                    map.panTo(position);
                });
            });
        })
        .catch(error => {
            console.error(error);
            setHTML("locker-detail", `<p>데이터를 불러오지 못했습니다.<br>${error}</p>`);
        });

    const reserveBtn = getEl("reserve-btn");
    const extendBtn = getEl("extend-btn");
    const cancelReserveBtn = getEl("cancel-reserve-btn");
    const timeSelect = getEl("timeSelect");
    const sizeSelect = getEl("sizeSelect");
    const payBtn = getEl("pay-btn");
    const openBtn = getEl("open-btn");
    const closeBtn = getEl("close-btn");

    if (reserveBtn) reserveBtn.addEventListener("click", reserveLocker);
    if (extendBtn) extendBtn.addEventListener("click", extendReservation);
    if (cancelReserveBtn) cancelReserveBtn.addEventListener("click", cancelReservation);
    if (timeSelect) timeSelect.addEventListener("change", calculatePrice);
    if (sizeSelect) sizeSelect.addEventListener("change", calculatePrice);
    if (payBtn) payBtn.addEventListener("click", payLocker);
    if (openBtn) openBtn.addEventListener("click", openLocker);
    if (closeBtn) closeBtn.addEventListener("click", closeLocker);

    calculatePrice();
    updateButtons();
}

window.onload = initMap;x