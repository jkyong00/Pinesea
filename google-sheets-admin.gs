/**
 * 서산 파인씨펜션 (pinesea.kr) — 평생 0원 관리자 모드 (요금·공지·예약 관리)
 *
 * Google 스프레드시트(파인씨펜션 관리자장부) + Apps Script 웹 앱 하나로
 * pinesea.kr/admin.html 관리자 페이지와 홈페이지 예약 접수를 함께 처리합니다.
 *
 * 시트 5개(자동 생성):
 *   1. 예약목록   : 접수시각, 예약상태(입금대기/예약확정/취소), 체크인, 체크아웃, 객실, 인원, 반려견, 예약자명, 연락처, 요청사항, 예상금액
 *   2. 월별달력   : B1에 조회 월(YYYY-MM) → 객실 10개 × 1~31일 (노랑=입금대기, 초록=예약확정)
 *   3. 객실요금   : 객실명, 기준인원, 최대인원, 비수기(일~목/금/토), 성수기(일~목/금/토), 메모
 *   4. 사이트설정 : 키 | 항목 | 값 (공지, 계좌, 전화, 입퇴실 시간, 반려견·바베큐·추가인원 요금, 성수기)
 *   5. 방문자     : 날짜(YYYY-MM-DD, KST) | 방문수  ← 홈페이지 하루 1회 hitVisit, 관리자만 getStats로 조회
 *
 * 보안:
 *   - 관리자 비밀번호는 이 파일에 없습니다. Apps Script [프로젝트 설정] → [스크립트 속성]의
 *     ADMIN_PW_HASH 에 SHA-256 16진수 해시만 저장합니다.
 *   - 공개 API(action=public)는 요금·설정만 돌려주고 예약자 개인정보는 절대 돌려주지 않습니다.
 *
 * [최초 설치 순서]
 *   1. 함수 선택: setupSheets → 실행 (권한 허용)
 *   2. 프로젝트 설정 → 스크립트 속성 → ADMIN_PW_HASH 에 비밀번호 SHA-256 해시 저장
 *   3. 배포 → 새 배포 → 웹 앱 (실행: 나, 액세스: 모든 사용자) → /exec 주소를 admin.html·index.html의 APPS_SCRIPT_URL에 넣기
 */

const NOTIFY_EMAIL = 'a42691000@gmail.com';
const PW_PROP = 'ADMIN_PW_HASH';
const TZ = 'Asia/Seoul';

const SH_BOOKINGS = '예약목록';
const SH_CALENDAR = '월별달력';
const SH_ROOMS = '객실요금';
const SH_SETTINGS = '사이트설정';
const SH_VISITS = '방문자';
const VISIT_HEADERS = ['날짜', '방문수'];

const BOOKING_HEADERS = ['접수시각', '예약상태', '체크인', '체크아웃', '객실', '인원', '반려견', '예약자명', '연락처', '요청사항', '예상금액'];
const ROOM_HEADERS = ['객실명', '기준인원', '최대인원', '비수기 일~목', '비수기 금', '비수기 토', '성수기 일~목', '성수기 금', '성수기 토', '메모'];
const STATUS_LIST = ['입금대기', '예약확정', '취소'];

// 공식 요금표(price-table-2027-v2.jpg) 기준 — 2027 시즌, 1박, 단위 원
const DEFAULT_ROOMS = [
  ['풍차동', 8, 12, 200000, 300000, 350000, 300000, 350000, 400000, '35평 · 방3(침대2)+온돌+거실 · 화장실2'],
  ['VIP 1동', 2, 4, 80000, 100000, 140000, 100000, 140000, 160000, '15평 · 방1(침대)+거실 · 화장실1'],
  ['VIP 2동', 2, 4, 80000, 100000, 140000, 100000, 140000, 160000, '15평 · 방1(침대)+거실 · 화장실1'],
  ['VIP 3동', 2, 4, 80000, 100000, 140000, 100000, 140000, 160000, '15평 · 방1(침대)+거실 · 화장실1'],
  ['VIP 1+2동 (가족단체동)', 4, 8, 150000, 190000, 270000, 190000, 270000, 310000, '독채 2동 연결 · 가족·소모임 추천'],
  ['바다 1동', 4, 6, 120000, 150000, 180000, 150000, 180000, 200000, '17평 · 방1(침대)+거실 · 화장실1'],
  ['바다 2동', 10, 15, 300000, 400000, 450000, 400000, 450000, 500000, '50평 · 방3(침대3)+거실 · 화장실2'],
  ['바다 3동', 6, 8, 150000, 220000, 260000, 220000, 260000, 300000, '26평 · 방2(침대2)+거실 · 화장실1'],
  ['바다 5동', 6, 8, 150000, 220000, 260000, 220000, 260000, 300000, '26평 · 방2(침대2)+거실 · 화장실1'],
  ['바다 6동', 4, 6, 120000, 150000, 180000, 150000, 180000, 200000, '17평 · 방1(침대)+거실 · 화장실1']
];

const SETTING_KEYS = [
  'notice', 'bank_account', 'phone', 'checkin_time', 'checkout_time',
  'pet_small_fee', 'pet_medium_fee', 'bbq_fee', 'extra_guest_fee', 'peak_period', 'updated_at'
];

const DEFAULT_SETTINGS = {
  notice: '',
  bank_account: '',
  phone: '010-5788-1967',
  checkin_time: '15:00',
  checkout_time: '11:00',
  pet_small_fee: '10000',
  pet_medium_fee: '20000',
  bbq_fee: '0',
  extra_guest_fee: '10000',
  peak_period: '7월 20일 ~ 8월 15일',
  updated_at: ''
};

const SETTING_LABELS = {
  notice: '공지사항 (홈페이지 상단 배너)',
  bank_account: '입금 계좌',
  phone: '대표 전화',
  checkin_time: '입실 시간',
  checkout_time: '퇴실 시간',
  pet_small_fee: '소형견(~6kg 미만) 요금',
  pet_medium_fee: '중형견(6~15kg 미만) 요금',
  bbq_fee: '바베큐 요금',
  extra_guest_fee: '기준 초과 1인당 1박 요금',
  peak_period: '성수기 기간',
  updated_at: '마지막 수정'
};

// ───────────────────────── 최초 설치 ─────────────────────────

function setupSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  // 1) 예약목록
  let list = ss.getSheetByName(SH_BOOKINGS);
  if (!list) {
    const first = ss.getSheets()[0];
    if (first && first.getLastRow() === 0 && /^(Sheet\d+|시트\d*)$/i.test(first.getName())) {
      first.setName(SH_BOOKINGS);
      list = first;
    } else {
      list = ss.insertSheet(SH_BOOKINGS);
    }
  }
  if (list.getLastColumn() === 0 || list.getRange(1, 1).getValue() === '') {
    list.getRange(1, 1, 1, BOOKING_HEADERS.length).setValues([BOOKING_HEADERS])
      .setBackground('#10203d').setFontColor('#ffffff').setFontWeight('bold').setHorizontalAlignment('center');
    list.setFrozenRows(1);
    list.setColumnWidths(1, 1, 130);
    list.setColumnWidths(2, 1, 85);
    list.setColumnWidths(3, 2, 92);
    list.setColumnWidths(5, 1, 180);
    list.setColumnWidths(6, 2, 90);
    list.setColumnWidths(8, 2, 110);
    list.setColumnWidths(10, 1, 220);
    list.setColumnWidths(11, 1, 110);
  }
  const statusRule = SpreadsheetApp.newDataValidation().requireValueInList(STATUS_LIST, true).build();
  list.getRange('B2:B1000').setDataValidation(statusRule);

  // 2) 월별달력
  let cal = ss.getSheetByName(SH_CALENDAR);
  if (!cal) cal = ss.insertSheet(SH_CALENDAR);
  if (cal.getLastRow() === 0) {
    const ym = Utilities.formatDate(new Date(), TZ, 'yyyy-MM');
    cal.getRange('A1').setValue('조회 월 (YYYY-MM) → B1을 바꾸면 달력이 바뀝니다').setFontWeight('bold');
    cal.getRange('B1').setValue(ym).setBackground('#fef6e5').setFontWeight('bold').setHorizontalAlignment('center');
    cal.getRange('C1').setValue('■ 노랑 = 입금대기   ■ 초록 = 예약확정').setFontColor('#666666').setFontSize(9);
    const headers = ['객실'];
    for (let d = 1; d <= 31; d++) headers.push(d + '일');
    cal.getRange(3, 1, 1, 32).setValues([headers])
      .setBackground('#10203d').setFontColor('#ffffff').setFontWeight('bold').setHorizontalAlignment('center');
    const roomNames = DEFAULT_ROOMS.map(function (r) { return r[0]; });
    roomNames.forEach(function (name, i) {
      cal.getRange(4 + i, 1).setValue(name).setFontWeight('bold').setBackground('#eef3f8');
    });
    cal.setFrozenRows(3);
    cal.setFrozenColumns(1);
    cal.setColumnWidth(1, 180);
    cal.setColumnWidths(2, 31, 58);
    cal.getRange(4, 2, 10, 31).setHorizontalAlignment('center').setVerticalAlignment('middle').setFontSize(9).setWrap(true);
  }

  // 3) 객실요금
  let rooms = ss.getSheetByName(SH_ROOMS);
  if (!rooms) rooms = ss.insertSheet(SH_ROOMS);
  if (rooms.getLastRow() === 0) {
    rooms.getRange(1, 1, 1, ROOM_HEADERS.length).setValues([ROOM_HEADERS])
      .setBackground('#10203d').setFontColor('#ffffff').setFontWeight('bold').setHorizontalAlignment('center');
    rooms.getRange(2, 1, DEFAULT_ROOMS.length, DEFAULT_ROOMS[0].length).setValues(DEFAULT_ROOMS);
    rooms.getRange(2, 4, DEFAULT_ROOMS.length, 6).setNumberFormat('#,##0');
    rooms.setFrozenRows(1);
    rooms.setColumnWidths(1, 1, 190);
    rooms.setColumnWidths(2, 2, 70);
    rooms.setColumnWidths(4, 6, 90);
    rooms.setColumnWidths(10, 1, 260);
    rooms.getRange(1, 4, 1, 3).setBackground('#1d3f7a');
    rooms.getRange(1, 7, 1, 3).setBackground('#9a6a12');
    rooms.getRange('A13').setValue('※ 요금은 1박 기준(원). 사이트 관리자 페이지(admin.html)에서 저장하면 이 시트와 홈페이지가 함께 바뀝니다.').setFontColor('#777777').setFontSize(9);
  }

  // 4) 사이트설정
  let settings = ss.getSheetByName(SH_SETTINGS);
  if (!settings) settings = ss.insertSheet(SH_SETTINGS);
  if (settings.getLastRow() === 0) {
    settings.getRange(1, 1, 1, 3).setValues([['키', '항목', '값']])
      .setBackground('#10203d').setFontColor('#ffffff').setFontWeight('bold');
    const rows = SETTING_KEYS.map(function (k) { return [k, SETTING_LABELS[k] || k, DEFAULT_SETTINGS[k] || '']; });
    settings.getRange(2, 1, rows.length, 3).setValues(rows);
    settings.setFrozenRows(1);
    settings.setColumnWidth(1, 150);
    settings.setColumnWidth(2, 190);
    settings.setColumnWidth(3, 380);
    settings.getRange('C2:C' + (rows.length + 1)).setWrap(true);
  }

  // 5) 방문자 (날짜별 방문수)
  ensureVisitsSheet_(ss);

  refreshCalendar();
  return 'setup done';
}

// ───────────────────────── 웹 앱 엔드포인트 ─────────────────────────

function doGet(e) {
  const p = (e && e.parameter) || {};
  const action = p.action || 'public';
  try {
    if (action === 'public' || action === 'ping') {
      return json_({ ok: true, service: 'pinesea-admin', settings: getPublicSettings_(), rooms: readRooms_() });
    }
    if (action === 'admin_data') {
      const auth = checkPw_(p.pw);
      if (!auth.ok) return json_(auth);
      return json_(buildAdminData_());
    }
    if (action === 'hitVisit' || action === 'visit') {
      return json_(hitVisit_());
    }
    if (action === 'getStats') {
      const auth = checkPw_(p.pw);
      if (!auth.ok) return json_(auth);
      return json_(getStats_());
    }
    return json_({ ok: false, error: '알 수 없는 요청입니다.' });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    const data = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const action = data.action || 'booking';

    // 공개: 홈페이지 예약 신청
    if (action === 'booking') return json_(handleBooking_(data));

    // 공개: 홈페이지 방문 집계 (하루 1회, 응답에 숫자 없음)
    if (action === 'hitVisit' || action === 'visit') return json_(hitVisit_(data));

    // 관리자: 로그인/데이터 조회
    if (action === 'admin_data') {
      const auth = checkPw_(data.pw);
      if (!auth.ok) return json_(auth);
      return json_(buildAdminData_());
    }

    // 관리자: 비밀번호 확인이 필요한 모든 변경
    const auth = checkPw_(data.pw);
    if (!auth.ok) return json_(auth);

    if (action === 'getStats') return json_(getStats_());
    if (action === 'save_rooms') return json_(saveRooms_(data.rooms));
    if (action === 'save_settings') return json_(saveSettings_(data.settings));
    if (action === 'update_booking_status') return json_(updateBookingStatus_(data.row, data.status));
    if (action === 'set_calendar_month') return json_(setCalendarMonth_(data.ym));
    if (action === 'change_password') return json_(changePassword_(data.new_pw));

    return json_({ ok: false, error: '알 수 없는 요청입니다.' });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

// ───────────────────────── 예약 접수 ─────────────────────────

function handleBooking_(data) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let list = ss.getSheetByName(SH_BOOKINGS);
  if (!list) {
    setupSheets();
    list = ss.getSheetByName(SH_BOOKINGS);
  }

  const checkin = clean_(data.checkin, 10);
  const checkout = clean_(data.checkout, 10);
  const room = clean_(data.room, 60);
  const guests = clean_(data.guests, 10);
  const pets = clean_(data.pets || data.pet, 60);
  const name = clean_(data.name, 40);
  const phone = clean_(data.phone, 30);
  const memo = clean_(data.memo || data.note, 300);

  if (!name && !phone) {
    return { ok: false, error: '예약자 성함과 연락처를 적어 주세요.' };
  }

  const estimate = computeEstimate_(room, checkin, checkout, guests, pets);
  const now = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');

  const row = [
    now,
    '입금대기',
    cell_(checkin),
    cell_(checkout),
    cell_(room),
    cell_(guests),
    cell_(pets),
    cell_(name),
    cell_(phone),
    cell_(memo),
    estimate
  ];
  list.appendRow(row);
  refreshCalendar();

  // 사장님 Gmail 즉시 알림
  try {
    const subject = '[파인씨펜션 새 예약] ' + room + ' · ' + name + ' (' + checkin + ')';
    const body =
      'pinesea.kr 홈페이지에서 새 예약 신청이 접수되었습니다.\n\n' +
      '• 상태: 입금대기\n' +
      '• 객실: ' + room + '\n' +
      '• 일정: ' + checkin + ' ~ ' + checkout + '\n' +
      '• 인원: ' + guests + '\n' +
      '• 반려견: ' + (pets || '없음') + '\n' +
      '• 예약자: ' + name + '\n' +
      '• 연락처: ' + phone + '\n' +
      '• 요청사항: ' + (memo || '-') + '\n' +
      '• 예상금액: ' + (estimate || '-') + '\n\n' +
      '※ pinesea.kr/admin.html 관리자 페이지 또는 구글 시트 [예약목록]에서 입금대기 → 예약확정으로 바꾸면 [월별달력]에 초록색으로 반영됩니다.\n' +
      '※ 시트 바로 열기: ' + ss.getUrl();
    MailApp.sendEmail(NOTIFY_EMAIL, subject, body);
  } catch (mailErr) {
    // 메일 알림 실패가 예약 접수 저장을 막지 않게 합니다.
  }

  return { ok: true, estimate: estimate };
}

function computeEstimate_(roomName, checkin, checkout, guests, pets) {
  if (!roomName) return '';
  const ci = parseYmd_(checkin);
  const co = parseYmd_(checkout);
  if (!ci || !co || co.getTime() <= ci.getTime()) return '';

  const rooms = readRooms_();
  let room = null;
  for (let i = 0; i < rooms.length; i++) {
    if (rooms[i].name === roomName) { room = rooms[i]; break; }
  }
  if (!room) return '';

  const settings = getPublicSettings_();
  const extraFee = num_(settings.extra_guest_fee);
  const smallFee = num_(settings.pet_small_fee);
  const mediumFee = num_(settings.pet_medium_fee);

  const nights = Math.round((co.getTime() - ci.getTime()) / 86400000);
  if (nights < 1 || nights > 60) return '';

  let stay = 0;
  for (let i = 0; i < nights; i++) {
    const d = new Date(ci.getFullYear(), ci.getMonth(), ci.getDate() + i);
    const m = d.getMonth() + 1;
    const day = d.getDate();
    const peak = (m === 7 && day >= 20) || (m === 8 && day <= 15);
    const dow = d.getDay();
    if (peak) {
      stay += dow === 5 ? room.peakFri : (dow === 6 ? room.peakSat : room.peakWk);
    } else {
      stay += dow === 5 ? room.offFri : (dow === 6 ? room.offSat : room.offWk);
    }
  }

  const g = parseInt(guests, 10) || 0;
  const extraGuests = Math.max(0, g - room.base) * extraFee * nights;

  let petTotal = 0;
  const petText = String(pets || '');
  if (petText.indexOf('중형') >= 0) petTotal += mediumFee;
  else if (petText.indexOf('소형') >= 0) petTotal += smallFee;
  else if (petText && petText !== '없음' && petText !== '0') {
    // 개수·체중을 직접 적은 경우('중형'/'소형' 표시가 없으면) 소형견 요금으로 어림
    petTotal += smallFee;
  }

  const total = stay + extraGuests + petTotal;
  let label = comma_(total) + '원';
  if (nights > 1) label += ' (' + nights + '박)';
  if (extraGuests > 0) label += ' · 추가인원 포함';
  if (petTotal > 0) label += ' · 반려견 별도';
  return label;
}

// ───────────────────────── 관리자 변경 ─────────────────────────

function saveRooms_(rooms) {
  if (!rooms || Object.prototype.toString.call(rooms) !== '[object Array]') {
    return { ok: false, error: '객실 데이터가 비어 있습니다.' };
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SH_ROOMS);
  if (!sh) return { ok: false, error: '객실요금 시트가 없습니다.' };

  const current = sh.getDataRange().getValues();
  const maxRows = Math.max(rooms.length, current.length - 1);
  const out = [];
  for (let i = 0; i < maxRows; i++) {
    const r = rooms[i];
    if (!r) { out.push(['', '', '', '', '', '', '', '', '', '']); continue; }
    const name = String(r.name || '').trim().slice(0, 60);
    out.push([
      name,
      num_(r.base),
      num_(r.max),
      num_(r.offWk),
      num_(r.offFri),
      num_(r.offSat),
      num_(r.peakWk),
      num_(r.peakFri),
      num_(r.peakSat),
      String(r.memo || '').slice(0, 200)
    ]);
  }
  sh.getRange(2, 1, out.length, 10).setValues(out);
  sh.getRange(2, 4, out.length, 6).setNumberFormat('#,##0');
  sh.getRange(2, 2, out.length, 2).setNumberFormat('0');

  // 사이트 설정의 마지막 수정 시각 갱신
  const settings = readSettings_();
  settings.updated_at = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
  writeSettings_(settings);
  refreshCalendar();

  return { ok: true, rooms: readRooms_(), settings: getPublicSettings_() };
}

function saveSettings_(incoming) {
  if (!incoming || typeof incoming !== 'object') {
    return { ok: false, error: '설정 데이터가 비어 있습니다.' };
  }
  const settings = readSettings_();
  SETTING_KEYS.forEach(function (k) {
    if (k === 'updated_at') return;
    if (Object.prototype.hasOwnProperty.call(incoming, k)) {
      settings[k] = String(incoming[k] == null ? '' : incoming[k]).trim().slice(0, 500);
    }
  });
  settings.updated_at = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
  writeSettings_(settings);
  return { ok: true, settings: getPublicSettings_() };
}

function updateBookingStatus_(row, status) {
  const rowNum = parseInt(row, 10);
  const st = String(status || '');
  if (!rowNum || rowNum < 2) return { ok: false, error: '예약 행 번호가 올바르지 않습니다.' };
  if (STATUS_LIST.indexOf(st) < 0) return { ok: false, error: '예약 상태 값이 올바르지 않습니다.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const list = ss.getSheetByName(SH_BOOKINGS);
  if (!list || rowNum > list.getLastRow()) return { ok: false, error: '해당 예약을 찾을 수 없습니다.' };
  list.getRange(rowNum, 2).setValue(st);
  refreshCalendar();
  const r = list.getRange(rowNum, 1, 1, BOOKING_HEADERS.length).getValues()[0];
  return {
    ok: true,
    booking: {
      row: rowNum,
      createdAt: r[0] instanceof Date ? Utilities.formatDate(r[0], TZ, 'yyyy-MM-dd HH:mm') : String(r[0] || ''),
      status: String(r[1] || ''),
      checkin: dateStr_(r[2]),
      checkout: dateStr_(r[3]),
      room: String(r[4] || ''),
      guests: String(r[5] || ''),
      pets: String(r[6] || ''),
      name: String(r[7] || ''),
      phone: String(r[8] || ''),
      memo: String(r[9] || ''),
      estimate: String(r[10] || '')
    }
  };
}

function setCalendarMonth_(ym) {
  const v = String(ym || '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) return { ok: false, error: '월 형식이 올바르지 않습니다 (YYYY-MM).' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cal = ss.getSheetByName(SH_CALENDAR);
  if (!cal) return { ok: false, error: '월별달력 시트가 없습니다.' };
  cal.getRange('B1').setValue(v);
  refreshCalendar();
  return { ok: true, calendarYm: v };
}

function changePassword_(newPw) {
  const np = String(newPw || '');
  if (np.length < 4) return { ok: false, error: '새 비밀번호는 4자 이상으로 정해 주세요.' };
  if (np.length > 64) return { ok: false, error: '새 비밀번호가 너무 깁니다.' };
  const props = PropertiesService.getScriptProperties();
  props.setProperty(PW_PROP, sha256Hex_(np));
  return { ok: true };
}

// ───────────────────────── 방문자 집계 ─────────────────────────

function ensureVisitsSheet_(ss) {
  ss = ss || SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SH_VISITS);
  if (!sh) {
    sh = ss.insertSheet(SH_VISITS);
    sh.getRange(1, 1, 1, VISIT_HEADERS.length).setValues([VISIT_HEADERS])
      .setBackground('#10203d').setFontColor('#ffffff').setFontWeight('bold').setHorizontalAlignment('center');
    sh.setFrozenRows(1);
    sh.setColumnWidth(1, 130);
    sh.setColumnWidth(2, 100);
  }
  return sh;
}

function visitDateStr_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  const s = String(v == null ? '' : v).trim();
  const m = s.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (!m) return s;
  return m[1] + '-' + pad2_(Number(m[2])) + '-' + pad2_(Number(m[3]));
}

// 공개: 오늘(KST) 방문수를 +1. 응답에는 { ok: true } 외 아무 값도 넣지 않습니다.
function hitVisit_() {
  const lock = LockService.getScriptLock();
  let locked = false;
  try {
    try { lock.waitLock(20000); locked = true; } catch (lockErr) { return { ok: false, error: '잠시 후 다시 시도해 주세요.' }; }
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = ensureVisitsSheet_(ss);
    const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
    const last = sh.getLastRow();
    let rowNum = 0;
    if (last >= 2) {
      const dates = sh.getRange(2, 1, last - 1, 1).getValues();
      for (let i = dates.length - 1; i >= 0; i--) {
        if (visitDateStr_(dates[i][0]) === today) { rowNum = i + 2; break; }
      }
    }
    if (rowNum) {
      const cell = sh.getRange(rowNum, 2);
      const cur = Number(cell.getValue()) || 0;
      cell.setValue(cur + 1);
    } else {
      const r = last + 1;
      sh.getRange(r, 1).setNumberFormat('@').setValue(today);
      sh.getRange(r, 2).setValue(1);
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    if (locked) { try { lock.releaseLock(); } catch (e) {} }
  }
}

// 관리자 전용: 오늘 방문 · 총 누적 방문 · 최근 7일(오늘 포함, 날짜 오름차순)
function getStats_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ensureVisitsSheet_(ss);
  const counts = {};
  let total = 0;
  const last = sh.getLastRow();
  if (last >= 2) {
    const values = sh.getRange(2, 1, last - 1, 2).getValues();
    for (let i = 0; i < values.length; i++) {
      const dk = visitDateStr_(values[i][0]);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dk)) continue;
      const n = num_(values[i][1]);
      if (n <= 0) continue;
      counts[dk] = (counts[dk] || 0) + n;
      total += n;
    }
  }
  const now = new Date();
  const today = Utilities.formatDate(now, TZ, 'yyyy-MM-dd');
  const recent = [];
  for (let i = 6; i >= 0; i--) {
    const dk = Utilities.formatDate(new Date(now.getTime() - i * 86400000), TZ, 'yyyy-MM-dd');
    recent.push({ date: dk, count: counts[dk] || 0 });
  }
  return { ok: true, today: counts[today] || 0, total: total, todayDate: today, recent: recent };
}

// ───────────────────────── 관리자 데이터 ─────────────────────────

function buildAdminData_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const list = ss.getSheetByName(SH_BOOKINGS);
  const cal = ss.getSheetByName(SH_CALENDAR);
  let calendarYm = '';
  if (cal) calendarYm = String(cal.getRange('B1').getDisplayValue()).trim();

  const bookings = [];
  if (list && list.getLastRow() >= 2) {
    const values = list.getRange(2, 1, list.getLastRow() - 1, BOOKING_HEADERS.length).getValues();
    for (let i = 0; i < values.length; i++) {
      const r = values[i];
      if (!r[0] && !r[7] && !r[2]) continue;
      bookings.push({
        row: i + 2,
        createdAt: r[0] instanceof Date ? Utilities.formatDate(r[0], TZ, 'yyyy-MM-dd HH:mm') : String(r[0] || ''),
        status: String(r[1] || ''),
        checkin: dateStr_(r[2]),
        checkout: dateStr_(r[3]),
        room: String(r[4] || ''),
        guests: String(r[5] || ''),
        pets: String(r[6] || ''),
        name: String(r[7] || ''),
        phone: String(r[8] || ''),
        memo: String(r[9] || ''),
        estimate: String(r[10] || '')
      });
    }
  }

  return {
    ok: true,
    settings: getPublicSettings_(),
    rooms: readRooms_(),
    bookings: bookings,
    calendarYm: calendarYm,
    sheetUrl: ss.getUrl(),
    today: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd')
  };
}

// ───────────────────────── 시트 읽기/쓰기 ─────────────────────────

function readRooms_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SH_ROOMS);
  if (!sh || sh.getLastRow() < 2) return [];
  const values = sh.getRange(2, 1, sh.getLastRow() - 1, 10).getValues();
  const out = [];
  for (let i = 0; i < values.length; i++) {
    const r = values[i];
    const name = String(r[0] || '').trim();
    if (!name || name.indexOf('※') === 0) continue;
    out.push({
      name: name,
      base: num_(r[1]),
      max: num_(r[2]),
      offWk: num_(r[3]),
      offFri: num_(r[4]),
      offSat: num_(r[5]),
      peakWk: num_(r[6]),
      peakFri: num_(r[7]),
      peakSat: num_(r[8]),
      memo: String(r[9] || '')
    });
  }
  return out;
}

function readSettings_() {
  const out = {};
  SETTING_KEYS.forEach(function (k) { out[k] = DEFAULT_SETTINGS[k] || ''; });
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SH_SETTINGS);
  if (!sh || sh.getLastRow() < 2) return out;
  const values = sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues();
  for (let i = 0; i < values.length; i++) {
    const key = String(values[i][0] || '').trim();
    if (!key) continue;
    const val = values[i][2];
    if (val instanceof Date) {
      out[key] = (key === 'checkin_time' || key === 'checkout_time')
        ? Utilities.formatDate(val, TZ, 'HH:mm')
        : Utilities.formatDate(val, TZ, 'yyyy-MM-dd HH:mm');
    } else {
      out[key] = String(val == null ? '' : val);
    }
  }
  return out;
}

function writeSettings_(settings) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SH_SETTINGS);
  if (!sh) { setupSheets(); sh = ss.getSheetByName(SH_SETTINGS); }
  const rows = SETTING_KEYS.map(function (k) {
    return [k, SETTING_LABELS[k] || k, settings[k] == null ? '' : String(settings[k])];
  });
  // 시트에 직접 추가한 사용자 키가 있으면 보존
  if (sh.getLastRow() > SETTING_KEYS.length + 1) {
    const extra = sh.getRange(SETTING_KEYS.length + 2, 1, sh.getLastRow() - SETTING_KEYS.length - 1, 3).getValues();
    extra.forEach(function (r) {
      if (String(r[0] || '').trim()) rows.push([String(r[0]), String(r[1] || ''), r[2] == null ? '' : String(r[2])]);
    });
  }
  sh.getRange(2, 3, rows.length, 1).setNumberFormat('@');
  sh.getRange(2, 1, rows.length, 3).setValues(rows);
}

function getPublicSettings_() {
  const s = readSettings_();
  const out = {};
  SETTING_KEYS.forEach(function (k) { out[k] = s[k] == null ? '' : String(s[k]); });
  return out;
}

// ───────────────────────── 월별달력 새로고침 ─────────────────────────

function refreshCalendar() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const list = ss.getSheetByName(SH_BOOKINGS);
  const cal = ss.getSheetByName(SH_CALENDAR);
  if (!list || !cal) return;

  const ym = String(cal.getRange('B1').getDisplayValue()).trim();
  const match = ym.match(/^(\d{4})-(\d{1,2})$/);
  if (!match) return;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  if (month < 0 || month > 11) return;
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  // 달력 시트 A4:A13 객실명
  const roomLabels = cal.getRange(4, 1, 10, 1).getValues().map(function (r) { return String(r[0] || '').trim(); });

  const grid = roomLabels.map(function () { return Array(31).fill(''); });
  const bgGrid = roomLabels.map(function () { return Array(31).fill('#ffffff'); });
  const fontGrid = roomLabels.map(function () { return Array(31).fill('#10203d'); });

  if (list.getLastRow() >= 2) {
    const values = list.getRange(2, 1, list.getLastRow() - 1, BOOKING_HEADERS.length).getValues();
    for (let i = 0; i < values.length; i++) {
      const row = values[i];
      const status = String(row[1] || '').trim();
      if (status === '취소') continue;
      const ci = parseYmd_(row[2]);
      const co = parseYmd_(row[3]);
      const room = String(row[4] || '').trim();
      const guest = String(row[7] || '예약자').trim();
      const rIdx = roomLabels.indexOf(room);
      if (rIdx < 0 || !ci || !co) continue;
      const confirmed = status === '예약확정';
      for (let d = 1; d <= daysInMonth; d++) {
        const cur = new Date(year, month, d);
        if (cur >= ci && cur < co) {
          grid[rIdx][d - 1] = guest + (confirmed ? '(확정)' : '(대기)');
          bgGrid[rIdx][d - 1] = confirmed ? '#c8ecd6' : '#ffe89a';
          fontGrid[rIdx][d - 1] = confirmed ? '#145a32' : '#7a5a00';
        }
      }
    }
  }

  const range = cal.getRange(4, 2, 10, 31);
  range.setValues(grid).setBackgrounds(bgGrid).setFontColors(fontGrid)
    .setFontSize(9).setHorizontalAlignment('center').setVerticalAlignment('middle').setWrap(true);
  cal.getRange('B1').setBackground('#fef6e5').setFontWeight('bold');
}

function onEdit(e) {
  if (!e || !e.range) return;
  const sh = e.range.getSheet().getName();
  if (sh === SH_BOOKINGS) {
    refreshCalendar();
  } else if (sh === SH_CALENDAR && e.range.getA1Notation() === 'B1') {
    refreshCalendar();
  }
}

// ───────────────────────── 비밀번호 ─────────────────────────

function checkPw_(pw) {
  const stored = PropertiesService.getScriptProperties().getProperty(PW_PROP);
  if (!stored) {
    return { ok: false, auth: false, error: 'NO_PW_SET: 관리자 비밀번호가 아직 설정되지 않았습니다.' };
  }
  if (!pw) return { ok: false, auth: false, error: '비밀번호를 입력해 주세요.' };
  const h = sha256Hex_(String(pw));
  if (h !== stored) return { ok: false, auth: false, error: '비밀번호가 올바르지 않습니다.' };
  return { ok: true };
}

function sha256Hex_(text) {
  const raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  let hex = '';
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i] < 0 ? raw[i] + 256 : raw[i];
    hex += (b < 16 ? '0' : '') + b.toString(16);
  }
  return hex;
}

// ───────────────────────── 공통 도우미 ─────────────────────────

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function clean_(v, max) {
  return String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').trim().slice(0, max || 100);
}

function cell_(v) {
  const s = String(v == null ? '' : v);
  // 스프레드시트 수식 주입 방지
  if (/^[=+\-@]/.test(s)) return "'" + s;
  return s;
}

function num_(v) {
  if (typeof v === 'number') return isFinite(v) ? Math.round(v) : 0;
  const n = Number(String(v == null ? '' : v).replace(/[^0-9.\-]/g, ''));
  return isFinite(n) ? Math.round(n) : 0;
}

function comma_(n) {
  const s = String(Math.round(Number(n) || 0));
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function pad2_(n) { return (n < 10 ? '0' : '') + n; }

function dateStr_(v) {
  if (!v) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return v.getFullYear() + '-' + pad2_(v.getMonth() + 1) + '-' + pad2_(v.getDate());
  }
  const d = parseYmd_(v);
  if (d) return d.getFullYear() + '-' + pad2_(d.getMonth() + 1) + '-' + pad2_(d.getDate());
  return String(v);
}

function parseYmd_(v) {
  if (!v) return null;
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return new Date(v.getFullYear(), v.getMonth(), v.getDate());
  }
  const m = String(v).match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return isNaN(d.getTime()) ? null : d;
}
