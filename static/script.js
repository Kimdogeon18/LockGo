let map = null;
let markers = [];
let destinationMarker = null;
let myLocationMarker = null;
let placesService = null;
let mapReady = false;
let selectedLocker = null;
let locked = true;
let lockersCache = [];
let currentReservationMinutes = 0;
let reservationMode = false;

const els = {
  startLat: document.getElementById('startLat'),
  startLng: document.getElementById('startLng'),
  endLat: document.getElementById('endLat'),
  endLng: document.getElementById('endLng'),
  currentLocationText: document.getElementById('currentLocationText'),
  locateBtn: document.getElementById('locateBtn'),
  destinationField: document.getElementById('destinationField'),
  destinationKeyword: document.getElementById('destinationKeyword'),
  destinationText: document.getElementById('destinationText'),
  lockerSearchKeyword: document.getElementById('lockerSearchKeyword'),
  searchLockerBtn: document.getElementById('searchLockerBtn'),
  searchDestinationBtn: document.getElementById('searchDestinationBtn'),
  sizeSelect: document.getElementById('sizeSelect'),
  minutesSelect: document.getElementById('minutesSelect'),
  moveOption: document.getElementById('moveOption'),
  categoryFilter: document.getElementById('categoryFilter'),
  loadBtn: document.getElementById('loadBtn'),
  recommendBtn: document.getElementById('recommendBtn'),
  recommendBtnBottom: document.getElementById('recommendBtnBottom'),
  lockerList: document.getElementById('lockerList'),
  lockerCount: document.getElementById('lockerCount'),
  recommendSummary: document.getElementById('recommendSummary'),
  recommendCards: document.getElementById('recommendCards'),
  toast: document.getElementById('toast'),
  mapStatus: document.getElementById('mapStatus'),
  mapEl: document.getElementById('map'),
};

function showToast(message) {
  if (!els.toast) return;
  els.toast.textContent = message;
  els.toast.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    els.toast.classList.remove('show');
  }, 2400);
}

function escapeHtml(text = '') {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function chipClass(category) {
  if ((category || '').includes('공공')) return 'chip chip-public';
  if ((category || '').includes('후보')) return 'chip chip-candidate';
  return 'chip chip-private';
}

function congestionChipClass(label) {
  if (label === '혼잡') return 'chip chip-danger';
  if (label === '보통') return 'chip chip-candidate';
  return 'chip chip-success';
}

function markerColor(locker) {
  if (locker.congestion_label === '혼잡') return '#ef4444';
  if (locker.congestion_label === '보통') return '#f59e0b';
  return '#22c55e';
}

function createMarkerImage(color) {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="28" height="38" viewBox="0 0 28 38">
      <path d="M14 0C6.268 0 0 6.268 0 14c0 10.5 14 24 14 24s14-13.5 14-24C28 6.268 21.732 0 14 0z" fill="${color}"/>
      <circle cx="14" cy="14" r="6" fill="white"/>
    </svg>`;
  return new kakao.maps.MarkerImage(
    'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg),
    new kakao.maps.Size(28, 38),
    { offset: new kakao.maps.Point(14, 38) }
  );
}

function safeLatLng(lat, lng) {
  const latNum = Number(lat);
  const lngNum = Number(lng);
  if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) return null;
  return new kakao.maps.LatLng(latNum, lngNum);
}

function getParams() {
  return new URLSearchParams({
    start_lat: els.startLat?.value || '',
    start_lng: els.startLng?.value || '',
    end_lat: els.endLat?.value || '',
    end_lng: els.endLng?.value || '',
    size: els.sizeSelect?.value || 'small',
    minutes: els.minutesSelect?.value || '240',
    move_option: els.moveOption?.value || 'none',
    category: els.categoryFilter?.value || '',
  });
}

function setMapStatus(message, visible = true) {
  if (!els.mapStatus) return;
  els.mapStatus.textContent = message;
  els.mapStatus.classList.toggle('hidden-field', !visible);
}

function relayoutMap() {
  if (!map) return;
  setTimeout(() => {
    try {
      map.relayout();
    } catch (e) {
      console.error(e);
    }
  }, 200);
}

function clearMarkers() {
  markers.forEach((marker) => marker.setMap(null));
  markers = [];
}

function focusLockerInList(lockerId) {
  if (!lockersCache.length) return;
  renderList(lockersCache, lockerId);

  setTimeout(() => {
    const target = document.getElementById(`locker-card-${lockerId}`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, 100);
}

function findLockerByKeyword() {
  const keyword = (els.lockerSearchKeyword?.value || '').trim().toLowerCase();

  if (!keyword) {
    showToast('보관소 이름이나 역명을 입력해 주세요.');
    return;
  }

  if (!lockersCache.length) {
    showToast('먼저 지도를 불러와 주세요.');
    return;
  }

  const found = lockersCache.find((locker) =>
    String(locker.name || '').toLowerCase().includes(keyword) ||
    String(locker.address || '').toLowerCase().includes(keyword)
  );

  if (!found) {
    showToast('검색한 보관소를 찾지 못했습니다.');
    return;
  }

  focusLockerInList(found.id);

  const pos = safeLatLng(found.lat, found.lng);
  if (map && pos) {
    map.panTo(pos);
  }

  openModal(found);
}

function makeMarker(locker) {
  const position = safeLatLng(locker.lat, locker.lng);
  if (!position) return null;

  let marker;
  try {
    marker = new kakao.maps.Marker({
      position,
      map,
      image: createMarkerImage(markerColor(locker)),
    });
  } catch (e) {
    marker = new kakao.maps.Marker({ position, map });
  }

  const info = `
    <div style="padding:10px 12px;font-size:13px;min-width:240px;line-height:1.6;">
      <strong style="font-size:15px;">${escapeHtml(locker.name || '')}</strong><br>
      <span style="color:#4b5563;">${escapeHtml(locker.category || '')} · ${escapeHtml(locker.source || '')}</span><br>
      <span>${escapeHtml(locker.address || '')}</span><br>
      <span>현재 상태: ${escapeHtml(locker.congestion_label || '')}</span>
    </div>
  `;

  const infowindow = new kakao.maps.InfoWindow({ content: info });

  kakao.maps.event.addListener(marker, 'mouseover', () => infowindow.open(map, marker));
  kakao.maps.event.addListener(marker, 'mouseout', () => infowindow.close());

  kakao.maps.event.addListener(marker, 'click', () => {
    map.panTo(position);
    focusLockerInList(locker.id);
    showToast(`${locker.name} 보관소를 선택했습니다.`);
  });

  return marker;
}

function updateMyLocationMarker() {
  if (!mapReady || !map) return;
  const position = safeLatLng(els.startLat?.value, els.startLng?.value);
  if (!position) return;

  if (!myLocationMarker) {
    myLocationMarker = new kakao.maps.Marker({ position, map });
  } else {
    myLocationMarker.setPosition(position);
    myLocationMarker.setMap(map);
  }
}

function updateDestinationMarker() {
  if (!mapReady || !map) return;
  const position = safeLatLng(els.endLat?.value, els.endLng?.value);

  if (!position) {
    if (destinationMarker) destinationMarker.setMap(null);
    return;
  }

  if (!destinationMarker) {
    destinationMarker = new kakao.maps.Marker({ position, map });
  } else {
    destinationMarker.setPosition(position);
    destinationMarker.setMap(map);
  }
}

function renderList(lockers, focusLockerId = null) {
  if (!els.lockerCount || !els.lockerList) return;

  let renderData = [...lockers];

  if (focusLockerId) {
    renderData.sort((a, b) => {
      if (a.id === focusLockerId) return -1;
      if (b.id === focusLockerId) return 1;
      return 0;
    });
  }

  els.lockerCount.textContent = `${renderData.length}곳`;

  if (!renderData.length) {
    els.lockerList.innerHTML = `
      <div class="locker-item">
        <h4>조건에 맞는 보관소가 없습니다</h4>
        <p style="margin-top:8px;color:#6b7280;line-height:1.6;">
          보관 크기, 이동 옵션, 카테고리 조건을 바꿔 다시 시도해 주세요.
        </p>
      </div>
    `;
    return;
  }

  els.lockerList.innerHTML = renderData.map((locker) => `
    <div class="locker-item ${locker.id === focusLockerId ? 'locker-item-active' : ''}" id="locker-card-${locker.id}">
      <h4>${escapeHtml(locker.name)}</h4>
      <div class="locker-meta">
        <span class="${chipClass(locker.category)}">${escapeHtml(locker.category)}</span>
        <span class="chip chip-gray">${escapeHtml(locker.source)}</span>
        <span class="${congestionChipClass(locker.congestion_label)}">${escapeHtml(locker.congestion_label)}</span>
      </div>
      <div class="locker-prices">
        <span class="chip chip-gray">보관 ${Number(locker.storage_price || 0).toLocaleString()}원</span>
        <span class="chip chip-gray">이동 ${Number(locker.move_price || 0).toLocaleString()}원</span>
        <span class="chip chip-gray">총 ${Number(locker.total_price || 0).toLocaleString()}원</span>
      </div>
      <div class="locker-stock">
        <span class="chip chip-gray">소형 ${Number(locker.small_available || 0)}</span>
        <span class="chip chip-gray">중형 ${Number(locker.medium_available || 0)}</span>
        <span class="chip chip-gray">대형 ${Number(locker.large_available || 0)}</span>
      </div>
      <p style="margin-top:10px;color:#6b7280;line-height:1.6;">${escapeHtml(locker.address || '')}</p>
      <button class="action-btn" onclick='openModal(${JSON.stringify(locker)})'>보관소 사용하기</button>
    </div>
  `).join('');
}

async function loadLockers() {
  try {
    const response = await fetch(`/api/lockers?${getParams().toString()}`);
    if (!response.ok) throw new Error('보관소 데이터를 불러오지 못했습니다.');

    const lockers = await response.json();
    lockersCache = lockers;
    renderList(lockers);

    if (mapReady && map) {
      clearMarkers();

      const bounds = new kakao.maps.LatLngBounds();
      let count = 0;

      lockers.forEach((locker) => {
        const marker = makeMarker(locker);
        const position = safeLatLng(locker.lat, locker.lng);

        if (marker && position) {
          markers.push(marker);
          bounds.extend(position);
          count += 1;
        }
      });

      updateMyLocationMarker();
      updateDestinationMarker();

      const myPos = safeLatLng(els.startLat?.value, els.startLng?.value);
      if (myPos) bounds.extend(myPos);

      if (count > 0) {
        setTimeout(() => {
          map.relayout();
          map.setBounds(bounds);
        }, 300);
      }
    }
  } catch (error) {
    console.error(error);
    showToast('보관소 데이터를 불러오지 못했습니다.');
  }
}

async function loadRecommendations() {
  if (els.moveOption?.value !== 'none' && (!els.endLat?.value || !els.endLng?.value)) {
    showToast('이동 서비스를 선택했다면 목적지를 먼저 찾아 주세요.');
    return;
  }

  try {
    const response = await fetch(`/api/recommend?${getParams().toString()}`);
    if (!response.ok) throw new Error('추천 데이터를 불러오지 못했습니다.');
    const data = await response.json();

    if (data.error) {
      showToast(data.error);
      return;
    }

    if (els.recommendSummary) {
      els.recommendSummary.textContent = `${data.summary.message} 추천 보관소 ${data.summary.count}곳을 표시했습니다.`;
    }

    if (els.recommendCards) {
      els.recommendCards.innerHTML = data.recommendations.map((locker, idx) => `
        <article class="recommend-card">
          <h3>${idx + 1}. ${escapeHtml(locker.name)}</h3>
          <p>${escapeHtml(locker.category)} · ${escapeHtml(locker.source)}</p>
          <ul>
            <li>총 예상 금액 ${Number(locker.total_price || 0).toLocaleString()}원</li>
            <li>내 위치 기준 ${locker.distance_from_start_km ?? '-'}km</li>
            <li>목적지 기준 ${locker.distance_to_end_km ?? '-'}km</li>
            <li>현재 상태 ${escapeHtml(locker.congestion_label || '')}</li>
          </ul>
        </article>
      `).join('');
    }
  } catch (error) {
    console.error(error);
    showToast('추천 데이터를 불러오지 못했습니다.');
  }
}

function getMoveInfo() {
  const moveOption = els.moveOption?.value || 'none';
  const startName = els.currentLocationText?.value || '내 위치';
  const endName = document.getElementById('destinationText')?.textContent || '-';

  let economyPrice = 0;
  let normalPrice = 0;
  let moveEta = '-';
  let selectedMovePrice = 0;

  if (moveOption === 'economy') {
    economyPrice = 2500;
    normalPrice = 4500;
    moveEta = '약 90분 ~ 120분';
    selectedMovePrice = economyPrice;
  } else if (moveOption === 'normal') {
    economyPrice = 2500;
    normalPrice = 4500;
    moveEta = '약 40분 ~ 60분';
    selectedMovePrice = normalPrice;
  }

  return {
    startName,
    endName,
    economyPrice,
    normalPrice,
    selectedMovePrice,
    moveEta,
  };
}

function getStoragePrice() {
  const timeEl = document.getElementById('modalTime');
  const useType = document.getElementById('useType')?.value || 'now';

  if (useType === 'reserve') {
    return 0;
  }

  const time = Number(timeEl?.value || 120);

  let price = 3000;
  if (time > 120) {
    price += Math.ceil((time - 120) / 30) * 500;
  }

  return price;
}

function updateModalByUseType() {
  const useType = document.getElementById('useType')?.value || 'now';
  const paymentActions = document.getElementById('paymentActions');
  const reserveActions = document.getElementById('reserveActions');
  const payMethod = document.getElementById('payMethod');
  const modalTime = document.getElementById('modalTime');

  if (useType === 'reserve') {
    reservationMode = true;
    if (paymentActions) paymentActions.classList.add('hidden-field');
    if (reserveActions) reserveActions.classList.remove('hidden-field');
    if (payMethod) payMethod.disabled = true;
    if (modalTime) modalTime.disabled = true;
  } else {
    reservationMode = false;
    if (paymentActions) paymentActions.classList.remove('hidden-field');
    if (reserveActions) reserveActions.classList.add('hidden-field');
    if (payMethod) payMethod.disabled = false;
    if (modalTime) modalTime.disabled = false;
  }

  calculatePrice();
}

function openModal(locker) {
  selectedLocker = locker;

  const modal = document.getElementById('paymentModal');
  const lockerName = document.getElementById('selectedLockerName');

  if (lockerName) {
    lockerName.innerText = locker.name || '선택한 보관소';
  }

  if (modal) {
    modal.classList.remove('hidden-field');
  }

  updateModalByUseType();
  calculatePrice();
}

function closeModal() {
  const modal = document.getElementById('paymentModal');
  if (modal) {
    modal.classList.add('hidden-field');
  }
}

function calculatePrice() {
  const totalPriceEl = document.getElementById('totalPrice');
  const storagePriceText = document.getElementById('storagePriceText');
  const economyMovePriceText = document.getElementById('economyMovePriceText');
  const normalMovePriceText = document.getElementById('normalMovePriceText');
  const moveEtaText = document.getElementById('moveEtaText');
  const summaryStart = document.getElementById('summaryStart');
  const summaryEnd = document.getElementById('summaryEnd');

  const useType = document.getElementById('useType')?.value || 'now';
  const storagePrice = getStoragePrice();
  const moveInfo = getMoveInfo();

  const finalTotal = useType === 'reserve'
    ? 0
    : storagePrice + moveInfo.selectedMovePrice;

  if (summaryStart) summaryStart.innerText = moveInfo.startName || '-';
  if (summaryEnd) summaryEnd.innerText = moveInfo.endName || '-';
  if (storagePriceText) storagePriceText.innerText = `${storagePrice.toLocaleString()}원`;
  if (economyMovePriceText) economyMovePriceText.innerText = `${moveInfo.economyPrice.toLocaleString()}원`;
  if (normalMovePriceText) normalMovePriceText.innerText = `${moveInfo.normalPrice.toLocaleString()}원`;
  if (moveEtaText) moveEtaText.innerText = moveInfo.moveEta;
  if (totalPriceEl) totalPriceEl.innerText = `${finalTotal.toLocaleString()}원`;
}

function confirmPayment() {
  closeModal();
  showToast('결제 완료');

  const lockPanel = document.getElementById('lockPanel');
  const reservationStatus = document.getElementById('reservationStatus');
  const extendBtn = document.getElementById('extendBtn');
  const cancelBtn = document.getElementById('cancelBtn');

  if (lockPanel) {
    lockPanel.classList.remove('hidden-field');
  }

  if (reservationStatus) {
    reservationStatus.innerText = '보관함 사용이 시작되었습니다. 결제 및 잠금 해제가 완료되었습니다.';
  }

  if (extendBtn) extendBtn.classList.add('hidden-field');
  if (cancelBtn) cancelBtn.classList.add('hidden-field');
}

function confirmReservation() {
  closeModal();
  currentReservationMinutes = 10;

  const lockPanel = document.getElementById('lockPanel');
  const reservationStatus = document.getElementById('reservationStatus');
  const extendBtn = document.getElementById('extendBtn');
  const cancelBtn = document.getElementById('cancelBtn');

  if (lockPanel) {
    lockPanel.classList.remove('hidden-field');
  }

  if (reservationStatus) {
    reservationStatus.innerText = `예약 완료. 현재 예약 시간은 ${currentReservationMinutes}분입니다.`;
  }

  if (extendBtn) extendBtn.classList.remove('hidden-field');
  if (cancelBtn) cancelBtn.classList.remove('hidden-field');

  showToast('10분 예약이 완료되었습니다.');
}

function extendReservation() {
  const reservationStatus = document.getElementById('reservationStatus');

  if (currentReservationMinutes >= 20) {
    showToast('연장은 최대 20분까지만 가능합니다.');
    return;
  }

  currentReservationMinutes += 10;

  if (reservationStatus) {
    reservationStatus.innerText = `예약이 연장되었습니다. 현재 예약 시간은 ${currentReservationMinutes}분입니다.`;
  }

  showToast(`예약 시간이 ${currentReservationMinutes}분으로 연장되었습니다.`);
}

function cancelReservation() {
  currentReservationMinutes = 0;

  const reservationStatus = document.getElementById('reservationStatus');
  const extendBtn = document.getElementById('extendBtn');
  const cancelBtn = document.getElementById('cancelBtn');

  if (reservationStatus) {
    reservationStatus.innerText = '예약이 취소되었습니다.';
  }

  if (extendBtn) extendBtn.classList.add('hidden-field');
  if (cancelBtn) cancelBtn.classList.add('hidden-field');

  showToast('예약이 취소되었습니다.');
}

function toggleLock() {
  locked = !locked;

  const lockStatus = document.getElementById('lockStatus');
  if (lockStatus) {
    lockStatus.innerText = locked ? '잠금 상태' : '열림 상태';
  }
}

function closeLockPanel() {
  const lockPanel = document.getElementById('lockPanel');
  if (lockPanel) {
    lockPanel.classList.add('hidden-field');
  }
}

window.openModal = openModal;
window.closeModal = closeModal;
window.confirmPayment = confirmPayment;
window.confirmReservation = confirmReservation;
window.extendReservation = extendReservation;
window.cancelReservation = cancelReservation;
window.toggleLock = toggleLock;
window.closeLockPanel = closeLockPanel;

function setCurrentLocation(lat, lng, label = '현재 위치') {
  if (els.startLat) els.startLat.value = lat;
  if (els.startLng) els.startLng.value = lng;
  if (els.currentLocationText) els.currentLocationText.value = label;

  if (mapReady && map) {
    const pos = safeLatLng(lat, lng);
    if (pos) {
      map.setCenter(pos);
      relayoutMap();
    }
  }

  updateMyLocationMarker();
}

function requestMyLocation() {
  if (!navigator.geolocation) {
    setCurrentLocation(37.49794, 127.02762, '기본 위치');
    loadLockers();
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (position) => {
      const { latitude, longitude } = position.coords;
      setCurrentLocation(
        latitude,
        longitude,
        `내 위치 (${latitude.toFixed(5)}, ${longitude.toFixed(5)})`
      );
      loadLockers();
    },
    () => {
      setCurrentLocation(37.49794, 127.02762, '기본 위치');
      loadLockers();
    },
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

function updateDestinationField() {
  const visible = els.moveOption?.value !== 'none';
  if (els.destinationField) {
    els.destinationField.classList.toggle('hidden-field', !visible);
  }

  if (!visible) {
    if (els.endLat) els.endLat.value = '';
    if (els.endLng) els.endLng.value = '';
    if (els.destinationKeyword) els.destinationKeyword.value = '';
    if (els.destinationText) {
      els.destinationText.textContent = '이동 서비스를 선택하면 목적지 근처 보관소를 추천합니다.';
    }
    updateDestinationMarker();
  }

  calculatePrice();
}

function searchDestination() {
  const keyword = els.destinationKeyword?.value.trim();
  if (!keyword) {
    showToast('목적지를 입력해 주세요.');
    return;
  }

  if (!placesService) {
    showToast('장소 검색 서비스를 불러오지 못했습니다.');
    return;
  }

  placesService.keywordSearch(keyword, async (result, status) => {
    if (status !== kakao.maps.services.Status.OK || !result.length) {
      showToast('목적지를 찾지 못했습니다.');
      return;
    }

    const place = result[0];

    if (els.endLat) els.endLat.value = place.y;
    if (els.endLng) els.endLng.value = place.x;
    if (els.destinationText) {
      els.destinationText.textContent = `${place.place_name} · ${place.address_name || place.road_address_name || ''}`;
    }

    updateDestinationMarker();

    if (mapReady && map) {
      const pos = safeLatLng(place.y, place.x);
      if (pos) {
        map.panTo(pos);
        relayoutMap();
      }
    }

    try {
      const response = await fetch(`/api/lockers?${getParams().toString()}`);
      if (!response.ok) throw new Error('보관소 데이터를 불러오지 못했습니다.');

      const lockers = await response.json();
      lockersCache = lockers;
      renderList(lockers);

      if (mapReady && map) {
        clearMarkers();

        const bounds = new kakao.maps.LatLngBounds();
        let count = 0;

        lockers.forEach((locker) => {
          const marker = makeMarker(locker);
          const position = safeLatLng(locker.lat, locker.lng);

          if (marker && position) {
            markers.push(marker);
            bounds.extend(position);
            count += 1;
          }
        });

        updateMyLocationMarker();
        updateDestinationMarker();

        const myPos = safeLatLng(els.startLat?.value, els.startLng?.value);
        if (myPos) bounds.extend(myPos);

        const endPos = safeLatLng(els.endLat?.value, els.endLng?.value);
        if (endPos) bounds.extend(endPos);

        if (count > 0) {
          setTimeout(() => {
            map.relayout();
            map.setBounds(bounds);
          }, 300);
        }
      }

      if (lockers.length > 0) {
        focusLockerInList(lockers[0].id);
        openModal(lockers[0]);
      } else {
        showToast('목적지 근처 보관소가 없습니다.');
      }
    } catch (error) {
      console.error(error);
      showToast('목적지 기준 보관소를 불러오지 못했습니다.');
    }
  });
}

function bindEvents() {
  els.loadBtn?.addEventListener('click', loadLockers);
  els.recommendBtn?.addEventListener('click', loadRecommendations);
  els.recommendBtnBottom?.addEventListener('click', loadRecommendations);
  els.locateBtn?.addEventListener('click', requestMyLocation);
  els.searchDestinationBtn?.addEventListener('click', searchDestination);
  els.searchLockerBtn?.addEventListener('click', findLockerByKeyword);
  els.moveOption?.addEventListener('change', updateDestinationField);

  els.destinationKeyword?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      searchDestination();
    }
  });

  els.lockerSearchKeyword?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      findLockerByKeyword();
    }
  });

  window.addEventListener('resize', relayoutMap);

  const modalTime = document.getElementById('modalTime');
  if (modalTime) {
    modalTime.addEventListener('change', calculatePrice);
  }

  const useType = document.getElementById('useType');
  if (useType) {
    useType.addEventListener('change', updateModalByUseType);
  }
}

function updateModalByUseType() {
  const useType = document.getElementById('useType')?.value || 'now';
  const paymentActions = document.getElementById('paymentActions');
  const reserveActions = document.getElementById('reserveActions');
  const payMethod = document.getElementById('payMethod');
  const modalTime = document.getElementById('modalTime');

  if (useType === 'reserve') {
    reservationMode = true;
    if (paymentActions) paymentActions.classList.add('hidden-field');
    if (reserveActions) reserveActions.classList.remove('hidden-field');
    if (payMethod) payMethod.disabled = true;
    if (modalTime) modalTime.disabled = true;
  } else {
    reservationMode = false;
    if (paymentActions) paymentActions.classList.remove('hidden-field');
    if (reserveActions) reserveActions.classList.add('hidden-field');
    if (payMethod) payMethod.disabled = false;
    if (modalTime) modalTime.disabled = false;
  }

  calculatePrice();
}

function bootApp() {
  if (!window.kakao || !window.kakao.maps) {
    setMapStatus('카카오맵 SDK를 불러오지 못했습니다.', true);
    return;
  }

  kakao.maps.load(() => {
    const center = safeLatLng(37.49794, 127.02762);

    map = new kakao.maps.Map(els.mapEl, {
      center,
      level: 5,
    });

    mapReady = true;
    placesService = new kakao.maps.services.Places();

    kakao.maps.event.addListener(map, 'tilesloaded', function () {
      setMapStatus('', false);
    });

    bindEvents();
    updateDestinationField();

    setTimeout(() => {
      map.relayout();
      requestMyLocation();
    }, 300);

    setTimeout(() => {
      map.relayout();
    }, 1200);
  });
}

window.addEventListener('DOMContentLoaded', bootApp);