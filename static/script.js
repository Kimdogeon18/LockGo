let map;
let selectedLocker = null;

let isReserved = false;
let isPaid = false;
let isOpened = false;

let countdown = 600;
let countdownTimer = null;
let reservedSize = null;
let reserveMaxSeconds = 1200;

function formatNumber(num) {
    return Number(num).toLocaleString("ko-KR");
}

function formatTime(seconds) {
    const min = String(Math.floor(seconds / 60)).padStart(2, "0");
    const sec = String(seconds % 60).padStart(2, "0");
    return `${min}:${sec}`;
}

function calculatePrice() {
    const time = parseInt(document.getElementById("timeSelect").value);
    const size = document.getElementById("sizeSelect").value;

    let basePrice = 1000 * time;
    let extra = 0;

    if (size === "medium") extra = 500;
    if (size === "large") extra = 1000;

    const total = basePrice + extra;
    document.getElementById("price-text").innerText = `${formatNumber(total)}원`;
    return total;
}

function getAvailableBySize(locker, size) {
    if (size === "small") return locker.small_available || 0;
    if (size === "medium") return locker.medium_available || 0;
    if (size === "large") return locker.large_available || 0;
    return 0;
}

function sizeToKorean(size) {
    if (size === "small") return "소형";
    if (size === "medium") return "중형";
    if (size === "large") return "대형";
    return "";
}

function updateButtons() {
    const reserveBtn = document.getElementById("reserve-btn");
    const extendBtn = document.getElementById("extend-btn");
    const cancelReserveBtn = document.getElementById("cancel-reserve-btn");
    const payBtn = document.getElementById("pay-btn");
    const openBtn = document.getElementById("open-btn");
    const closeBtn = document.getElementById("close-btn");

    reserveBtn.disabled = !selectedLocker || isReserved;
    extendBtn.disabled = !isReserved || countdown >= reserveMaxSeconds;
    cancelReserveBtn.disabled = !isReserved;

    payBtn.disabled = !selectedLocker || isPaid;
    openBtn.disabled = !selectedLocker || !isPaid || isOpened;
    closeBtn.disabled = !selectedLocker || !isOpened;
}

function resetReserveOnly() {
    isReserved = false;
    countdown = 600;
    reservedSize = null;

    clearInterval(countdownTimer);
    countdownTimer = null;

    document.getElementById("reserve-status").innerText = selectedLocker
        ? "선택된 보관함이 있습니다. 크기를 고른 뒤 예약할 수 있습니다."
        : "아직 예약된 보관함이 없습니다.";

    document.getElementById("countdown-box").classList.add("hidden");
    document.getElementById("countdown-text").innerText = "10:00";

    updateButtons();
}

function resetPaymentOnly() {
    isPaid = false;
    isOpened = false;
    document.getElementById("usage-status").innerText = "현재 상태: 대기";
}

function startCountdown() {
    const countdownBox = document.getElementById("countdown-box");
    const countdownText = document.getElementById("countdown-text");

    countdownBox.classList.remove("hidden");
    countdownText.innerText = formatTime(countdown);

    clearInterval(countdownTimer);

    countdownTimer = setInterval(() => {
        countdown -= 1;
        countdownText.innerText = formatTime(countdown);

        if (countdown <= 0) {
            clearInterval(countdownTimer);
            countdownTimer = null;
            isReserved = false;
            reservedSize = null;
            document.getElementById("reserve-status").innerText = "예약 시간이 만료되어 자동 해제되었습니다.";
            countdownBox.classList.add("hidden");
            updateButtons();
        }
    }, 1000);
}

function reserveLocker() {
    if (!selectedLocker) {
        alert("먼저 지도에서 보관함을 선택해주세요.");
        return;
    }

    const size = document.getElementById("reserveSizeSelect").value;
    const available = getAvailableBySize(selectedLocker, size);

    if (available <= 0) {
        alert("선택한 크기의 빈 보관함이 없어 예약할 수 없습니다.");
        return;
    }

    isReserved = true;
    countdown = 600;
    reservedSize = size;

    document.getElementById("reserve-status").innerHTML =
        `<strong>${selectedLocker.name}</strong>의 <strong>${sizeToKorean(size)}</strong> 보관함 예약이 완료되었습니다. 현재 예약 시간은 10분이며 최대 20분까지만 가능합니다.`;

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

    if (countdown > reserveMaxSeconds) {
        countdown = reserveMaxSeconds;
    }

    document.getElementById("reserve-status").innerHTML =
        `<strong>${selectedLocker.name}</strong>의 <strong>${sizeToKorean(reservedSize)}</strong> 예약이 연장되었습니다. 현재 최대 ${Math.floor(countdown / 60)}분까지 유지됩니다.`;

    document.getElementById("countdown-text").innerText = formatTime(countdown);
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

    document.getElementById("reserve-status").innerText = "예약이 취소되었습니다.";
    document.getElementById("countdown-box").classList.add("hidden");
    document.getElementById("countdown-text").innerText = "10:00";

    updateButtons();
}

function payLocker() {
    if (!selectedLocker) {
        alert("먼저 지도에서 보관함을 선택해주세요.");
        return;
    }

    const total = calculatePrice();
    isPaid = true;

    document.getElementById("usage-status").innerText =
        `현재 상태: 사전정산 완료 (${formatNumber(total)}원)`;

    updateButtons();
}

function openLocker() {
    if (!selectedLocker || !isPaid) {
        alert("먼저 사전정산을 진행해주세요.");
        return;
    }

    isOpened = true;
    document.getElementById("usage-status").innerText = "현재 상태: 원격 열기 완료";
    updateButtons();
}

function closeLocker() {
    if (!selectedLocker || !isOpened) {
        alert("현재 열려 있는 보관함이 없습니다.");
        return;
    }

    isOpened = false;
    isPaid = false;

    document.getElementById("usage-status").innerText = "현재 상태: 사용 종료 및 닫힘";
    updateButtons();
}

function createMarkerImage(availableCount) {
    const color = availableCount > 0 ? "#2563eb" : "#dc2626";

    const svg = `
        <svg xmlns="http://www.w3.org/2000/svg" width="36" height="48" viewBox="0 0 36 48">
            <path d="M18 0C8.1 0 0 8.1 0 18c0 12.5 18 30 18 30s18-17.5 18-30C36 8.1 27.9 0 18 0z" fill="${color}"/>
            <circle cx="18" cy="18" r="8" fill="white"/>
        </svg>
    `;

    return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
}

function renderLockerDetail(locker) {
    const detailBox = document.getElementById("locker-detail");
    const reservableClass = locker.reservable ? "status-yes" : "status-no";
    const reservableText = locker.reservable ? "이용 가능" : "이용 불가";

    selectedLocker = locker;
    resetReserveOnly();
    resetPaymentOnly();

    detailBox.innerHTML = `
        <div class="detail-title">${locker.name}</div>
        <div class="detail-sub">
            ${locker.detail_location || "상세 위치 정보 없음"}<br>
            ${locker.road_address || ""}
        </div>

        <div class="info-grid">
            <div class="stat">
                <div class="label">전체 보관함 수</div>
                <div class="value">${locker.total_count}개</div>
            </div>
            <div class="stat">
                <div class="label">현재 사용 가능 수</div>
                <div class="value">${locker.available_count}개</div>
            </div>
        </div>

        <div class="info-box">
            <strong>크기별 사용 가능 수</strong><br>
            대형 ${locker.large_available}개 / 중형 ${locker.medium_available}개 / 소형 ${locker.small_available}개
        </div>

        <div class="info-box">
            <strong>기준 거점</strong><br>
            ${locker.station_group} 근처 (${locker.distance_km}km)
        </div>

        <div class="info-box">
            <strong>이용 가능 여부</strong><br>
            <span class="${reservableClass}">${reservableText}</span>
        </div>

        <div class="info-box">
            <strong>제어 방식</strong><br>
            ${locker.control_type || "정보 없음"}
        </div>

        <div class="info-box small-text">
            <strong>이용 요금 설명</strong><br>
            ${locker.price_info || "정보 없음"}
        </div>

        <div class="info-box small-text">
            <strong>이용 방법</strong><br>
            ${locker.usage_info || "정보 없음"}
        </div>
    `;

    calculatePrice();
    updateButtons();
}

function initMap() {
    const mapContainer = document.getElementById("map");

    map = new kakao.maps.Map(mapContainer, {
        center: new kakao.maps.LatLng(37.544, 126.969),
        level: 6
    });

    fetch("/api/map-lockers")
        .then(response => response.json())
        .then(data => {
            if (data.error) {
                document.getElementById("locker-detail").innerHTML = `<p>${data.error}</p>`;
                return;
            }

            if (!Array.isArray(data) || data.length === 0) {
                document.getElementById("locker-detail").innerHTML = `<p>표시할 보관함 데이터가 없습니다.</p>`;
                return;
            }

            data.forEach(locker => {
                const position = new kakao.maps.LatLng(locker.lat, locker.lng);

                const markerImage = new kakao.maps.MarkerImage(
                    createMarkerImage(locker.available_count),
                    new kakao.maps.Size(36, 48)
                );

                const marker = new kakao.maps.Marker({
                    map: map,
                    position: position,
                    title: locker.name,
                    image: markerImage
                });

                const infoWindow = new kakao.maps.InfoWindow({
                    content: `
                        <div style="padding:10px;min-width:220px;font-size:13px;line-height:1.5;">
                            <strong>${locker.name}</strong><br>
                            사용 가능: ${locker.available_count}개 / 전체: ${locker.total_count}개<br>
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
            document.getElementById("locker-detail").innerHTML =
                `<p>데이터를 불러오지 못했습니다.<br>${error}</p>`;
        });

    document.getElementById("reserve-btn").addEventListener("click", reserveLocker);
    document.getElementById("extend-btn").addEventListener("click", extendReservation);
    document.getElementById("cancel-reserve-btn").addEventListener("click", cancelReservation);

    document.getElementById("timeSelect").addEventListener("change", calculatePrice);
    document.getElementById("sizeSelect").addEventListener("change", calculatePrice);
    document.getElementById("pay-btn").addEventListener("click", payLocker);
    document.getElementById("open-btn").addEventListener("click", openLocker);
    document.getElementById("close-btn").addEventListener("click", closeLocker);

    calculatePrice();
    updateButtons();
}

window.onload = initMap;