import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Activity, ClientConfig, DayClock, DayResponse, RecordGap, Visit } from '../../shared/types';
import { api } from '../api';
import { usePageTitle } from '../bookmarks';
import { activityLabel, addDays, visitNumbers, dateLabel, duration, googleEarthUrl, googleMapsUrl, homeClockName, km, offsetOf, semanticLabel, timeOnDay, todayIn, utcLabel } from '../format';
import { Calendar } from './Calendar';
import { MapView, areaHint, visitName } from './MapView';
import { NoteForm, TagList, EstimatedChip } from './NoteForm';

interface Props {
  date: string;
  config: ClientConfig;
  onDate: (date: string) => void;
}

type Item =
  | { kind: 'visit'; v: Visit; no: number }
  | { kind: 'activity'; a: Activity }
  | { kind: 'gap'; g: RecordGap }
  | { kind: 'zone'; offset: number; at: number };

/** 1日の区切り方（現地時刻か、日本時間か）を覚えておく場所 */
const CLOCK_KEY = 'gtexp.dayClock';

function loadClock(): DayClock {
  try {
    return localStorage.getItem(CLOCK_KEY) === 'home' ? 'home' : 'local';
  } catch {
    return 'local';
  }
}

/** 記録の時刻文字列（始まり） */
function startOf(it: Item): string {
  return it.kind === 'visit' ? it.v.start : it.kind === 'activity' ? it.a.start : it.kind === 'gap' ? it.g.start : '';
}

export function DayView({ date, config, onDate }: Props) {
  usePageTitle(dateLabel(date));
  const [day, setDay] = useState<DayResponse | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  // 現地時刻（その時刻にいた所の時刻）で区切るか、日本時間（設定の時差）で区切るか
  const [clock, setClock] = useState<DayClock>(loadClock);
  const changeClock = (c: DayClock) => {
    setClock(c);
    try {
      localStorage.setItem(CLOCK_KEY, c);
    } catch {
      // 覚えられなくても、表示は切り替える
    }
  };
  // スマホ幅では暦を畳んでおく（地図とリストを優先する）
  const [showCal, setShowCal] = useState(() => matchMedia('(min-width: 801px)').matches);
  const sideRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLDivElement>(null);
  const pinCal = usePinCalendar(sideRef, navRef, showCal);

  useEffect(() => {
    let alive = true;
    setError('');
    setSelected(null);
    api
      .day(date, clock)
      .then((d) => alive && setDay(d))
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [date, clock]);

  const items = useMemo<Item[]>(() => {
    if (!day) return [];
    const numbers = visitNumbers(day.visits);
    const list: (Item & { t: number; order: number })[] = [
      ...day.visits.map((v) => ({ kind: 'visit' as const, v, no: numbers.get(v.id) ?? 0, t: v.startMs, order: v.hierarchyLevel })),
      ...day.activities.map((a) => ({ kind: 'activity' as const, a, t: a.startMs, order: -1 })),
      ...(day.gaps ?? []).map((g) => ({ kind: 'gap' as const, g, t: g.startMs, order: -2 })),
    ];
    // 同じ時刻なら、移動 → 主な滞在 → 入れ子の場所 の順
    list.sort((x, y) => x.t - y.t || x.order - y.order);
    if (day.clock === 'home') return list;
    // 現地時刻のときは、時差が変わったところに区切りの行を入れる（入れ子の滞在は外の滞在と同じ時差なので見ない）
    const out: Item[] = [];
    let offset: number | null = null;
    for (const it of list) {
      if (it.kind !== 'visit' || it.v.hierarchyLevel === 0) {
        const o = offsetOf(startOf(it));
        if (offset !== null && o !== offset) out.push({ kind: 'zone', offset: o, at: it.t });
        offset = o;
      }
      out.push(it);
    }
    return out;
  }, [day]);

  // この日の時差（現地時刻のとき）。途中で変わった日は、最初と最後
  const zones = useMemo(() => {
    const list = items.filter((it) => it.kind !== 'zone').map((it) => offsetOf(startOf(it)));
    return list.length ? [list[0], list[list.length - 1]] : [];
  }, [items]);
  const home = config.tzOffsetMinutes;
  const abroad = day?.clock === 'local' && zones.some((o) => o !== home);
  // 現地時刻で区切って、時差が変わったために 24 時間でなくなった日の長さ（時間）
  const hours = day?.clock === 'local' && day.toMs - day.fromMs !== 86400_000 ? Math.round((day.toMs - day.fromMs) / 360_000) / 10 : null;

  // 名前を付けたら、同じ場所の他の滞在にも反映する
  const updateNote = (placeId: string, note: Visit['note']) => {
    setDay((d) => d && { ...d, visits: d.visits.map((v) => (v.placeId === placeId ? { ...v, note } : v)) });
  };

  const totalKm = day ? day.activities.reduce((s, a) => s + a.distanceM, 0) : 0;

  return (
    <div class="split-view">
      <aside class="side" ref={sideRef}>
        {/* 日付の行はスクロールしても上に残す。PC の幅で、カレンダーと合わせても左の欄の半分に満たないときは、カレンダーも残す（styles.css の .day-head） */}
        <div class={`day-head${pinCal ? ' pinned' : ''}`}>
          <div class="date-nav" ref={navRef}>
            <button type="button" class="icon-btn" onClick={() => onDate(addDays(date, -1))} title="前の日">‹</button>
            <input type="date" value={date} onChange={(e) => e.currentTarget.value && onDate(e.currentTarget.value)} />
            <button type="button" class="icon-btn" onClick={() => onDate(addDays(date, 1))} title="次の日">›</button>
            <button type="button" class="text-btn" onClick={() => onDate(todayIn(config.tzOffsetMinutes))}>今日</button>
            <button type="button" class="text-btn" onClick={() => setShowCal(!showCal)}>{showCal ? 'カレンダーを閉じる' : 'カレンダー'}</button>
          </div>
          {showCal && <Calendar selected={date} onPick={onDate} />}
        </div>

        <h2 class="day-title">{dateLabel(date)}</h2>
        {(abroad || hours !== null || clock === 'home') && (
          <div class="day-clock">
            {day?.clock === 'local' && (abroad || hours !== null) && zones.length > 0 && (
              <span class="muted">
                現地時刻（{zones[0] === zones[1] ? utcLabel(zones[0]) : `${utcLabel(zones[0])} → ${utcLabel(zones[1])}`}）
                {hours !== null && `・時差が変わったため、この日は ${hours} 時間です`}
              </span>
            )}
            <label class="check">
              <input type="checkbox" checked={clock === 'home'} onChange={(e) => changeClock(e.currentTarget.checked ? 'home' : 'local')} />
              {homeClockName(home)}で見る
            </label>
          </div>
        )}
        {day && (day.visits.length > 0 || day.activities.length > 0) && (
          <p class="muted">滞在 {day.visits.filter((v) => v.hierarchyLevel === 0).length} 件・移動 {km(totalKm)}</p>
        )}
        {day?.trips.map((t) => (
          <a class="trip-banner" href={`#/trip/${t.startMs}`}>
            🧳 旅行中：{t.start.slice(0, 10)} 〜 {t.end.slice(0, 10)}
            {t.distanceKm ? `（出発地から ${t.distanceKm}km）` : ''}
            <span class="trip-banner-more">旅行の記録 ›</span>
          </a>
        ))}
        {error && <p class="error">{error}</p>}
        {day && items.length === 0 && <p class="muted">この日の記録はありません。</p>}

        <ol class="timeline">
          {items.map((it) =>
            it.kind === 'visit' ? (
              <VisitItem
                key={`v${it.v.id}`}
                v={it.v}
                no={it.no}
                date={date}
                selected={selected === it.v.id}
                onSelect={() => setSelected(it.v.id)}
                onNote={updateNote}
              />
            ) : it.kind === 'activity' ? (
              <ActivityItem key={`a${it.a.id}`} a={it.a} date={date} />
            ) : it.kind === 'gap' ? (
              <GapItem key={`g${it.g.startMs}`} g={it.g} date={date} />
            ) : (
              <ZoneItem key={`z${it.at}`} offset={it.offset} home={home} />
            ),
          )}
        </ol>
      </aside>
      <section class="main">
        <MapView
          apiKey={config.mapsApiKey}
          mapId={config.mapId}
          visits={day?.visits ?? []}
          activities={day?.activities ?? []}
          path={day?.path ?? []}
          selectedId={selected}
          onSelect={(id) => {
            setSelected(id);
            document.getElementById(`visit-${id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          }}
        />
      </section>
    </div>
  );
}

/**
 * カレンダーも上に残すか。PC の幅（801px 以上）で、日付の行とカレンダーの高さが左の欄の高さの半分に満たないとき。
 * カレンダーは、月によって 4〜6 行と高さが変わるが、月を移るたびに残したり外したりしないよう、いつも 6 行として測る。
 * 画面の大きさ・カレンダーの開け閉めが変わったら測り直す
 */
function usePinCalendar(sideRef: { current: HTMLElement | null }, navRef: { current: HTMLElement | null }, showCal: boolean): boolean {
  const [pin, setPin] = useState(false);
  useEffect(() => {
    const side = sideRef.current;
    const nav = navRef.current;
    if (!side || !nav) return;
    const wide = matchMedia('(min-width: 801px)');
    const measure = () => {
      const cal = side.querySelector<HTMLElement>('.calendar');
      // 日付の行・カレンダー（上の余白 8px）と、残すときに付ける余白・区切り線（上 12px・下 8px・線 1px）
      // 日付の行の高さは、残すときに付く余白・区切り線を除いて測る（付いているかどうかで結果が変わらないように）
      const st = getComputedStyle(nav);
      const navH = nav.offsetHeight - parseFloat(st.paddingTop) - parseFloat(st.paddingBottom) - parseFloat(st.borderBottomWidth);
      const head = navH + (cal ? calendarHeight6(cal) + 8 : 0) + 21;
      setPin(wide.matches && !!cal && head < side.clientHeight / 2);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(side);
    ro.observe(nav);
    const cal = side.querySelector('.calendar');
    if (cal) ro.observe(cal);
    wide.addEventListener('change', measure);
    measure();
    return () => {
      ro.disconnect();
      wide.removeEventListener('change', measure);
    };
  }, [showCal]);
  return pin;
}

/** カレンダーの高さを、日の行が 6 行あるとして出す（今の行数との差を、1 行の高さと行の間で足す） */
function calendarHeight6(cal: HTMLElement): number {
  const grid = cal.querySelector<HTMLElement>('.calendar-grid');
  const day = cal.querySelector<HTMLElement>('.calendar-day');
  if (!grid || !day) return cal.offsetHeight;
  // 格子の中は、曜日の見出し 7 つと、1 日より前の空き・日付
  const rows = Math.ceil((grid.children.length - 7) / 7);
  const gap = parseFloat(getComputedStyle(grid).rowGap) || 0;
  return cal.offsetHeight + (6 - rows) * (day.offsetHeight + gap);
}

function VisitItem({ v, no, date, selected, onSelect, onNote }: {
  v: Visit;
  no: number;
  date: string;
  selected: boolean;
  onSelect: () => void;
  onNote: (placeId: string, note: Visit['note']) => void;
}) {
  const [editing, setEditing] = useState(false);
  const label = semanticLabel(v.semanticType);
  const nested = v.hierarchyLevel > 0;
  return (
    <li id={`visit-${v.id}`} class={`visit${nested ? ' nested' : ''}${selected ? ' selected' : ''}`} onClick={onSelect}>
      <span class={`badge type-${v.semanticType}`} title={nested ? '施設内の滞在先' : undefined}>
        {nested ? '' : no}
      </span>
      <div class="visit-body">
        <div class="visit-time">
          {timeOnDay(v.start, date)} 〜 {timeOnDay(v.end, date)}
          <span class="muted">（{duration(v.startMs, v.endMs)}）</span>
          {v.estimated && <EstimatedChip />}
        </div>
        <div class="visit-name">
          <a href={`#/place/${encodeURIComponent(v.placeId)}`} onClick={(e) => e.stopPropagation()} title="この場所の記録を見る">
            {visitName(v)}
          </a>
          {v.note?.name && label && <span class="chip">{label}</span>}
          {v.note && <TagList tags={v.note.tags} />}
        </div>
        {v.note?.memo && !editing && <div class="visit-memo">{v.note.memo}</div>}
        <div class="visit-meta muted">
          {v.address ? areaHint(v) && `${areaHint(v)}・` : `${v.lat.toFixed(5)}, ${v.lng.toFixed(5)}・`}通算 {v.visitCount} 回
        </div>
        <div class="visit-actions" onClick={(e) => e.stopPropagation()}>
          <a href={googleMapsUrl(v.lat, v.lng, v.placeId)} target="_blank" rel="noopener">Google マップ</a>
          <a href={googleEarthUrl(v.lat, v.lng)} target="_blank" rel="noopener">Google Earth</a>
          <button type="button" class="link-btn" onClick={() => setEditing(!editing)}>
            {v.note?.name ? '名前・メモを編集' : '名前・メモを設定'}
          </button>
        </div>
        {editing && (
          <NoteForm
            placeId={v.placeId}
            note={v.note}
            onSaved={(note) => {
              onNote(v.placeId, note);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        )}
      </div>
    </li>
  );
}

/** 時差が変わったところの区切り（現地時刻で出しているとき） */
function ZoneItem({ offset, home }: { offset: number; home: number }) {
  const diff = (offset - home) / 60;
  return (
    <li class="zone-change muted">
      ここから {utcLabel(offset)}
      {diff !== 0 && `（${homeClockName(home)}との時差 ${diff > 0 ? '+' : '−'}${Math.abs(diff)} 時間）`}
    </li>
  );
}

/** 記録なし（滞在にも移動にも記録されていない時間） */
function GapItem({ g, date }: { g: RecordGap; date: string }) {
  return (
    <li class="activity gap">
      <span class="activity-icon">⋯</span>
      <span>
        記録なし
        <span class="muted">
          {' '}{timeOnDay(g.start, date)} 〜 {timeOnDay(g.end, date)}（{duration(g.startMs, g.endMs)}）
        </span>
      </span>
    </li>
  );
}

function ActivityItem({ a, date }: { a: Activity; date: string }) {
  const [icon, label] = activityLabel(a.type);
  return (
    <li class="activity">
      <span class="activity-icon">{icon}</span>
      <span>
        {label}
        {a.distanceM > 0 && ` ${a.distanceEstimated ? '約 ' : ''}${km(a.distanceM)}`}
        <span class="muted">
          {' '}{timeOnDay(a.start, date)} 〜 {timeOnDay(a.end, date)}（{duration(a.startMs, a.endMs)}）
        </span>
      </span>
    </li>
  );
}
