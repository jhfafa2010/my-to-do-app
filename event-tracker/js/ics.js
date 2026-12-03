/* 캘린더(.ics) 파일 만들기 — 안드로이드 기본 캘린더/구글 캘린더에서 바로 열 수 있다. */
(function (global) {
  'use strict';

  var CRLF = '\r\n';
  var TZID = 'Asia/Seoul';

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function ymdToIcs(ymd) {
    return ymd.replace(/-/g, '');
  }

  function stampUtc(date) {
    return String(date.getUTCFullYear()) + pad(date.getUTCMonth() + 1) + pad(date.getUTCDate()) +
      'T' + pad(date.getUTCHours()) + pad(date.getUTCMinutes()) + pad(date.getUTCSeconds()) + 'Z';
  }

  /* RFC 5545: 역슬래시, 세미콜론, 쉼표, 줄바꿈 이스케이프 */
  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r?\n/g, '\\n');
  }

  /* 75옥텟 줄바꿈(folding). UTF-8 바이트 기준으로 자른다. */
  function fold(line) {
    var encoder = new TextEncoder();
    var out = [];
    var current = '';
    var bytes = 0;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      var size = encoder.encode(ch).length;
      if (bytes + size > 73) {
        out.push(current);
        current = ' ' + ch;
        bytes = 1 + size;
      } else {
        current += ch;
        bytes += size;
      }
    }
    out.push(current);
    return out.join(CRLF);
  }

  function timezoneBlock() {
    return [
      'BEGIN:VTIMEZONE',
      'TZID:' + TZID,
      'X-LIC-LOCATION:' + TZID,
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0900',
      'TZOFFSETTO:+0900',
      'TZNAME:KST',
      'END:STANDARD',
      'END:VTIMEZONE'
    ];
  }

  /* 발표일 오전 9시 이벤트 + 하루 전·당일 알람 */
  function build(event) {
    var ymd = ymdToIcs(event.announceDate);
    var title = '[발표] ' + (event.name || '응모 이벤트');
    var descLines = [];
    if (event.prize) descLines.push('상품: ' + event.prize);
    if (event.startDate || event.endDate) {
      descLines.push('응모 기간: ' + (event.startDate || '?') + ' ~ ' + (event.endDate || '?'));
    }
    if (event.note) descLines.push('메모: ' + event.note);
    descLines.push('응모 이벤트 관리 앱에서 만든 일정입니다.');

    var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//응모 이벤트 관리//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH']
      .concat(timezoneBlock())
      .concat([
        'BEGIN:VEVENT',
        'UID:' + (event.id || 'event') + '-announce@event-tracker',
        'DTSTAMP:' + stampUtc(new Date()),
        'DTSTART;TZID=' + TZID + ':' + ymd + 'T090000',
        'DTEND;TZID=' + TZID + ':' + ymd + 'T093000',
        'SUMMARY:' + esc(title),
        'DESCRIPTION:' + esc(descLines.join('\n')),
        'TRANSP:TRANSPARENT',
        'STATUS:CONFIRMED',
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'DESCRIPTION:' + esc('내일 발표: ' + (event.name || '')),
        'TRIGGER:-P1D',
        'END:VALARM',
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'DESCRIPTION:' + esc('오늘 발표: ' + (event.name || '')),
        'TRIGGER:PT0M',
        'END:VALARM',
        'END:VEVENT',
        'END:VCALENDAR'
      ]);

    return lines.map(fold).join(CRLF) + CRLF;
  }

  function fileName(event) {
    var base = (event.name || '응모 이벤트')
      .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40) || '응모 이벤트';
    return '발표-' + base + '-' + (event.announceDate || '') + '.ics';
  }

  global.IcsFile = { build: build, fileName: fileName };
})(window);
