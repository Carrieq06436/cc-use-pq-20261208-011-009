import {demand, integer, identity} from './contract.js';
import {endpoint} from './delivery.js';

export function cleanNotice(input) {
  demand(input && typeof input === 'object' && !Array.isArray(input),
    400, 'INVALID_INPUT', '停运通知必须为对象');
  const fields = ['destination', 'band', 'dispatchDays', 'reason'];
  demand(Object.keys(input).every(key => fields.includes(key)),
    400, 'INVALID_INPUT', '停运通知包含未知字段');
  const destination = identity(input.destination, '配送地');
  const band = input.band === 'chilled' || input.band === 'ambient' ? input.band : null;
  demand(band, 400, 'INVALID_INPUT', '温层格式错误');
  const site = endpoint(destination);
  demand(site.bands.includes(band), 422, 'BAND_UNAVAILABLE', '该配送点不承运此温层');
  demand(Array.isArray(input.dispatchDays) && input.dispatchDays.length >= 1 &&
    input.dispatchDays.length <= 7, 400, 'INVALID_INPUT', '停运时段必须为一至七个发运日');
  const days = [...new Set(input.dispatchDays.map(day => integer(day, -2, 6, '发运日')))]
    .sort((a, b) => a - b);
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  demand(reason.length >= 2 && reason.length <= 80, 400, 'INVALID_INPUT', '请填写停运原因');
  return {destination, band, dispatchDays: days, reason};
}

export function noticeKey(notice) {
  return notice.destination + '|' + notice.band + '|' + notice.dispatchDays.join(',');
}

export function createNoticeBoard() {
  const notices = [];

  function findIndex(notice) {
    const key = noticeKey(notice);
    return notices.findIndex(item => noticeKey(item) === key);
  }

  return {
    list() {
      return structuredClone(notices);
    },
    add(input) {
      const notice = cleanNotice(input);
      const existing = findIndex(notice);
      if (existing >= 0) {
        notices[existing] = notice;
        return {notice: structuredClone(notice), repeated: true};
      }
      notices.push(notice);
      return {notice, repeated: false};
    },
    clear() {
      const removed = notices.length;
      notices.length = 0;
      return {cleared: removed};
    },
    activeFor(destination, band, dispatch) {
      const match = notices.find(item => item.destination === destination &&
        item.band === band && item.dispatchDays.includes(dispatch));
      return match ? structuredClone(match) : null;
    },
    suspends(destination, band, dispatch) {
      return this.activeFor(destination, band, dispatch) !== null;
    },
  };
}
