// MS Project が書き出す形に近い MSPDI XML（合成データ。実案件のデータは使わない）。単体テストと e2e で共用。
// 稼働: 月〜金・休日 2026-01-12。要約タスク「設計」→「調達」の依存、稼働日ラグ（2日）、カスタム項目を含む。
// MS Project 上の日付: 基本設計 1/5〜1/7、詳細設計 1/13〜1/14（ラグ2日＋土日＋休日）、機器発注 1/15、発注完了 1/15 終業。
const weekDays = [1, 2, 3, 4, 5, 6, 7]
  .map((dt) => `<WeekDay><DayType>${dt}</DayType><DayWorking>${dt === 1 || dt === 7 ? 0 : 1}</DayWorking></WeekDay>`)
  .join('');

const task = (uid: number, name: string, wbs: string, level: number, extra: string): string =>
  `<Task><UID>${uid}</UID><ID>${uid}</ID><Name>${name}</Name><Active>1</Active><Manual>0</Manual><WBS>${wbs}</WBS>` +
  `<OutlineNumber>${wbs}</OutlineNumber><OutlineLevel>${level}</OutlineLevel>${extra}</Task>`;
const leaf = (start: string, finish: string, hours: number, milestone = false): string =>
  `<Start>${start}</Start><Finish>${finish}</Finish><Duration>PT${hours}H0M0S</Duration><DurationFormat>7</DurationFormat>` +
  `<Milestone>${milestone ? 1 : 0}</Milestone><Summary>0</Summary>`;
const link = (pred: number, lag = 0): string =>
  `<PredecessorLink><PredecessorUID>${pred}</PredecessorUID><Type>1</Type><CrossProject>0</CrossProject>` +
  `<LinkLag>${lag}</LinkLag><LagFormat>7</LagFormat></PredecessorLink>`;
const ext = (id: number, value: string): string =>
  `<ExtendedAttribute><FieldID>${id}</FieldID><Value>${value}</Value></ExtendedAttribute>`;

export const MSPDI_SAMPLE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Project xmlns="http://schemas.microsoft.com/project">
<Name>sample.xml</Name><Title>サンプル工程</Title><StartDate>2026-01-05T08:00:00</StartDate>
<MinutesPerDay>480</MinutesPerDay><CalendarUID>1</CalendarUID>
<ExtendedAttributes>
<ExtendedAttribute><FieldID>188743731</FieldID><FieldName>テキスト1</FieldName><Alias>担当部門</Alias></ExtendedAttribute>
<ExtendedAttribute><FieldID>188743734</FieldID><FieldName>テキスト2</FieldName><Alias>フェーズ</Alias></ExtendedAttribute>
</ExtendedAttributes>
<Calendars><Calendar><UID>1</UID><Name>標準</Name><IsBaseCalendar>1</IsBaseCalendar><BaseCalendarUID>-1</BaseCalendarUID>
<WeekDays>${weekDays}</WeekDays>
<Exceptions><Exception><EnteredByOccurrences>0</EnteredByOccurrences><TimePeriod><FromDate>2026-01-12T00:00:00</FromDate><ToDate>2026-01-12T23:59:00</ToDate></TimePeriod><Occurrences>1</Occurrences><Name>休日</Name><Type>1</Type><DayWorking>0</DayWorking></Exception></Exceptions>
</Calendar></Calendars>
<Tasks>
${task(0, 'サンプル工程', '0', 0, '<Summary>1</Summary>')}
${task(1, '設計', '1', 1, '<Summary>1</Summary>')}
${task(2, '基本設計', '1.1', 2, leaf('2026-01-05T08:00:00', '2026-01-07T17:00:00', 24) + ext(188743731, '設計部') + ext(188743734, 'ー'))}
${task(3, '詳細設計', '1.2', 2, leaf('2026-01-13T08:00:00', '2026-01-14T17:00:00', 16) + link(2, 9600) + ext(188743734, '基本計画'))}
${task(4, '調達', '2', 1, '<Summary>1</Summary>' + link(1))}
${task(5, '機器発注', '2.1', 2, leaf('2026-01-15T08:00:00', '2026-01-15T17:00:00', 8))}
${task(6, '発注完了', '2.2', 2, leaf('2026-01-15T17:00:00', '2026-01-15T17:00:00', 0, true) + link(5))}
</Tasks>
<Resources><Resource><UID>0</UID><ID>0</ID><Type>1</Type></Resource></Resources>
<Assignments><Assignment><UID>1</UID><TaskUID>2</TaskUID><ResourceUID>-65535</ResourceUID></Assignment></Assignments>
</Project>
`;
