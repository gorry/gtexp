import { useState } from 'preact/hooks';
import type { TagCount } from '../../shared/types';
import { useTags } from '../tags';
import { hashtag } from './NoteForm';

const OPEN_KEY = 'gtexp.tagPanel';
const SORT_KEY = 'gtexp.tagPanelSort';

type TagSort = 'count' | 'name';

function loadPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function savePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 覚えられなくても動く
  }
}

/** 検索語の中の「#タグ」（そろえたもの）。# の付いていない語は数えない */
function queryTags(q: string): Set<string> {
  return new Set(
    q
      .split(/\s+/)
      .filter((w) => /^[#＃]/.test(w))
      .map((w) => w.replace(/^[#＃]+/, ''))
      .filter(Boolean),
  );
}

/** 検索語にそのタグを足す・外す（ほかの語はそのまま） */
function toggleTag(q: string, tag: string): string {
  const words = q.split(/\s+/).filter(Boolean);
  const isTag = (w: string) => /^[#＃]/.test(w) && w.replace(/^[#＃]+/, '') === tag;
  const next = words.some(isTag) ? words.filter((w) => !isTag(w)) : [...words, hashtag(tag)];
  return next.join(' ');
}

interface Props {
  /** いまの検索語 */
  q: string;
  onChange: (q: string) => void;
  /** 変わると読み直す（まとめてタグ付けのあとなど） */
  reload: unknown;
}

/** 場所の一覧の「タグ」の欄。使われているタグを件数付きで並べ、押すと検索語に足す（もう一度押すと外す） */
export function TagPanel({ q, onChange, reload }: Props) {
  const [open, setOpen] = useState(() => loadPref(OPEN_KEY) === '1');
  const [sort, setSort] = useState<TagSort>(() => (loadPref(SORT_KEY) === 'name' ? 'name' : 'count'));
  const tags = useTags(true, reload);
  const selected = queryTags(q);

  const total = tags ? tags.notes.length + tags.lists.length : null;
  const sorted = (list: TagCount[]) => (sort === 'name' ? [...list].sort((a, b) => a.tag.localeCompare(b.tag, 'ja')) : list);

  const row = (list: TagCount[]) => (
    <div class="chips tag-panel-list">
      {sorted(list).map((t) => (
        <button
          type="button"
          class={`chip-btn${selected.has(t.tag) ? ' on' : ''}`}
          aria-pressed={selected.has(t.tag)}
          onClick={() => onChange(toggleTag(q, t.tag))}
        >
          {hashtag(t.tag)}
          <span class="tag-count">{t.count.toLocaleString()}</span>
        </button>
      ))}
    </div>
  );

  return (
    <div class="tag-panel">
      <div class="tag-panel-head">
        <button
          type="button"
          class="text-btn tag-panel-toggle"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            savePref(OPEN_KEY, open ? '0' : '1');
          }}
        >
          {open ? '▾' : '▸'} タグ{total !== null && `（${total.toLocaleString()}）`}
        </button>
        {open && total !== 0 && (
          <select
            value={sort}
            onChange={(e) => {
              const v = e.currentTarget.value as TagSort;
              setSort(v);
              savePref(SORT_KEY, v);
            }}
            aria-label="タグの並べ替え"
          >
            <option value="count">件数順</option>
            <option value="name">名前順</option>
          </select>
        )}
      </div>
      {open && tags && (
        <>
          {total === 0 && <p class="muted note">タグはまだありません。場所の名前・メモ・タグの編集で追加できます。</p>}
          {tags.notes.length > 0 && row(tags.notes)}
          {tags.lists.length > 0 && (
            <>
              <div class="tag-panel-sub muted">保存リスト</div>
              {row(tags.lists)}
            </>
          )}
        </>
      )}
    </div>
  );
}
